import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiExtraModels,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { OriginGuard } from '../../../common/http/security/origin.guard';
import { MetricsService } from '../../../common/observability/metrics.service';
import { ProblemDetailsDto } from '../../../common/openapi/problem-details.dto';
import {
  SessionAuthGuard,
  type AuthenticatedRequest,
} from '../../identity/authentication/guards/session-auth.guard';
import {
  NotificationsService,
  type NotificationStreamPayload,
} from '../services/notifications.service';

const MAX_SSE_STREAMS_PER_ACCOUNT = 5;

@ApiTags('notifications')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ProblemDetailsDto)
@Controller('notifications')
export class NotificationsController {
  constructor(
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
    @Optional()
    @Inject(MetricsService)
    private readonly metrics?: MetricsService,
  ) {}

  @Get()
  @UseGuards(SessionAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List personal inbox notifications and unread count (RLS-scoped)',
  })
  list(
    @Req() request: Request & AuthenticatedRequest,
    @Query('limit') limit?: string,
    @Query('unreadOnly') unreadOnly?: string,
  ) {
    const parsedLimit = limit ? Number.parseInt(limit, 10) : 30;
    return this.notifications.listForAccount(request.principal.accountId, {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : 30,
      unreadOnly: unreadOnly === 'true',
    });
  }

  @Post('read-all')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mark all unread inbox notifications as read' })
  markAllRead(@Req() request: Request & AuthenticatedRequest) {
    return this.notifications.markAllRead(request.principal.accountId);
  }

  @Post(':id/read')
  @UseGuards(SessionAuthGuard, OriginGuard)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Mark a single notification as read' })
  markRead(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: Request & AuthenticatedRequest,
  ) {
    return this.notifications.markRead(request.principal.accountId, id);
  }

  @Get('stream')
  @UseGuards(SessionAuthGuard)
  @ApiOperation({
    summary:
      'Stream real-time personal notifications over Server-Sent Events (Redis Pub/Sub backed)',
  })
  async stream(
    @Req() request: Request & AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const accountId = request.principal.accountId;
    const slot = await this.notifications.acquireStreamSlotAsync(
      accountId,
      MAX_SSE_STREAMS_PER_ACCOUNT,
    );
    if (!slot.acquired) {
      response.status(429).json({
        type: 'https://stack-atlas.dev/problems/too-many-streams',
        title: 'Too Many Active Notification Streams',
        status: 429,
        detail: 'Maximum concurrent notification SSE streams exceeded.',
        code: 'too_many_sse_streams',
      });
      return;
    }

    if (request.destroyed || response.writableEnded) {
      await this.notifications.releaseStreamSlotAsync(
        accountId,
        slot.slotId,
        slot.distributed,
      );
      return;
    }

    this.metrics?.incrementSseActiveStreams();

    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders?.();

    const lastEventId =
      typeof request.headers['last-event-id'] === 'string'
        ? request.headers['last-event-id'].trim()
        : '';

    const seenIds = new Set<string>();
    const buffered: NotificationStreamPayload[] = [];
    let snapshotReady = false;
    let closed = false;
    let unsubscribeFn: (() => void) | null = null;

    const writeEvent = (eventName: string, id: string, data: unknown) => {
      if (closed || response.writableEnded) return;
      response.write(
        `id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`,
      );
    };

    const listener = (payload: NotificationStreamPayload) => {
      if (closed) return;
      if (!snapshotReady) {
        buffered.push(payload);
        return;
      }
      if (seenIds.has(payload.id)) return;
      seenIds.add(payload.id);
      writeEvent('notification', payload.id, payload);
    };

    let heartbeat: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      if (unsubscribeFn) {
        unsubscribeFn();
        unsubscribeFn = null;
      }
      this.notifications.unsubscribe(listener);
      void this.notifications.releaseStreamSlotAsync(
        accountId,
        slot.slotId,
        slot.distributed,
      );
      this.metrics?.decrementSseActiveStreams();
    };

    request.on('close', cleanup);
    response.on('close', cleanup);

    try {
      // Subscribe BEFORE taking initial DB snapshot so events arriving during SELECT are never lost.
      const unsub = await this.notifications.subscribeReady(
        accountId,
        listener,
        1_500,
      );
      // R2-P1-1: If client disconnected while subscribeReady was in flight, unsubscribe immediately!
      if (closed || request.destroyed || response.writableEnded) {
        unsub();
        cleanup();
        return;
      }
      unsubscribeFn = unsub;

      const snapshot = await this.notifications.listForAccount(accountId, {
        limit: 20,
      });
      if (closed || request.destroyed || response.writableEnded) {
        cleanup();
        return;
      }

      writeEvent('snapshot', snapshot.items[0]?.id ?? '0', {
        unreadCount: snapshot.unreadCount,
        items: lastEventId
          ? snapshot.items.filter((item) => item.id !== lastEventId)
          : snapshot.items,
      });
      for (const item of snapshot.items) {
        seenIds.add(item.id);
      }
      snapshotReady = true;

      for (const pending of buffered) {
        if (!seenIds.has(pending.id)) {
          seenIds.add(pending.id);
          writeEvent('notification', pending.id, pending);
        }
      }
      buffered.length = 0;

      heartbeat = setInterval(() => {
        if (!closed && !response.writableEnded) {
          response.write(': keep-alive\n\n');
        }
      }, 15_000);
      heartbeat.unref?.();
    } catch {
      cleanup();
      if (!response.writableEnded) {
        response.end();
      }
    }
  }
}
