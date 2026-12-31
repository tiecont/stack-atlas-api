import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ScimService } from '../services/scim.service';

@ApiTags('scim')
@Controller('scim/v2')
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  @Get('Users')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({
    summary: 'SCIM 2.0 list users provisioned for the organization',
  })
  async listUsers(@Req() request: Request) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.listUsers(orgId);
  }

  @Get('Users/:userId')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({ summary: 'SCIM 2.0 get a single provisioned user by ID' })
  async getUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: Request,
  ) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.getUser(orgId, userId);
  }

  @Post('Users')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({ summary: 'SCIM 2.0 provision a user into the organization' })
  async createUser(
    @Req() request: Request,
    @Body()
    body: {
      userName?: string;
      emails?: Array<{ value: string }>;
      active?: boolean;
    },
  ) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.provisionUser(orgId, body);
  }

  @Patch('Users/:userId')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({
    summary:
      'SCIM 2.0 patch user (deactivation atomically suspends user and revokes all sessions)',
  })
  async patchUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: Request,
    @Body()
    body: {
      active?: boolean;
      Operations?: Array<{ op?: string; path?: string; value?: unknown }>;
    },
  ) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.patchUser(orgId, userId, body);
  }

  @Put('Users/:userId')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({ summary: 'SCIM 2.0 replace user active status' })
  async putUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: Request,
    @Body() body: { active?: boolean },
  ) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.patchUser(orgId, userId, body);
  }

  @Delete('Users/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'SCIM 2.0 deactivate user and revoke all sessions' })
  async deleteUser(
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() request: Request,
  ): Promise<void> {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    await this.scim.patchUser(orgId, userId, { active: false });
  }

  @Get('Groups')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({ summary: 'SCIM 2.0 list groups (teams) in the organization' })
  async listGroups(@Req() request: Request) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.listGroups(orgId);
  }

  @Post('Groups')
  @Header('Content-Type', 'application/scim+json')
  @ApiOperation({ summary: 'SCIM 2.0 create group (team) in the organization' })
  async createGroup(
    @Req() request: Request,
    @Body() body: { displayName?: string; externalId?: string },
  ) {
    const orgId = await this.scim.authenticateBearer(
      request.get('authorization'),
    );
    return this.scim.createGroup(orgId, body);
  }
}
