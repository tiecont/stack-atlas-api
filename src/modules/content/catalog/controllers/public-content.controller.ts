import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { RateLimit } from '../../../../common/http/security/rate-limit.decorator';
import { RateLimitGuard } from '../../../../common/http/security/rate-limit.guard';
import { ProblemDetailsDto } from '../../../../common/openapi/problem-details.dto';
import { problemDetailsResponse } from '../../../../common/openapi/problem-response';
import {
  OptionalApiKeyOrPublicGuard,
  RequireApiKeyScopes,
  type ApiKeyAuthenticatedRequest,
} from '../../../organizations/guards/api-key-auth.guard';
import { ContentCatalogService } from '../services/content-catalog.service';
import type { PublishedContentRecord } from '../types/content-catalog.types';
import {
  ContentDocumentResponseDto,
  ContentSeoResponseDto,
  PublicContentResponseDto,
  PublicContentSearchItemResponseDto,
  PublicContentSearchResponseDto,
  PublicContentCatalogResponseDto,
  ResolveRedirectResponseDto,
} from '../dto/content-catalog.dto';
import { withContentProblems } from '../helpers/content-http-problems';
import { ContentItemNotFoundError } from '../types/content-catalog.types';

@ApiTags('content')
@ApiExtraModels(
  ProblemDetailsDto,
  ContentDocumentResponseDto,
  ContentSeoResponseDto,
  PublicContentSearchItemResponseDto,
  PublicContentCatalogResponseDto,
  ResolveRedirectResponseDto,
)
@Controller('content')
export class PublicContentController {
  constructor(private readonly catalog: ContentCatalogService) {}

  @Get('search')
  @UseGuards(OptionalApiKeyOrPublicGuard, RateLimitGuard)
  @RequireApiKeyScopes('content:read')
  @RateLimit('public_search')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({ summary: 'Search published article content' })
  @ApiQuery({ name: 'q', required: false, maxLength: 160 })
  @ApiOkResponse({ type: PublicContentSearchResponseDto })
  @ApiResponse(problemDetailsResponse(400, 'Invalid public content search'))
  searchPublished(
    @Query('q') query: unknown,
    @Req() request?: Request & ApiKeyAuthenticatedRequest,
  ): Promise<PublicContentSearchResponseDto> {
    return withContentProblems(
      (async () => ({
        items: (
          await this.catalog.searchPublishedContent(
            query,
            request?.apiKeyPrincipal?.orgId,
          )
        ).map(toPublicContentSearchItem),
      }))(),
    );
  }

  @Get('catalog')
  @UseGuards(OptionalApiKeyOrPublicGuard, RateLimitGuard)
  @RequireApiKeyScopes('content:read')
  @RateLimit('public_catalog')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({ summary: 'Get the published content catalog metadata' })
  @ApiOkResponse({ type: PublicContentCatalogResponseDto })
  @ApiServiceUnavailableResponse(
    problemDetailsResponse(
      503,
      'Public content catalog is not ready or failed integrity validation',
    ),
  )
  getPublicCatalog(): Promise<PublicContentCatalogResponseDto> {
    return withContentProblems(
      (async () => {
        const catalog = await this.catalog.getPublicContentCatalog();
        return {
          schema_version: catalog.schema_version,
          sourceCommitSha: catalog.sourceCommitSha,
          checksumSha256: catalog.checksumSha256,
          generatedAt: catalog.createdAt.toISOString(),
          site: catalog.site,
          topics: catalog.topics,
          categories: catalog.categories,
          paths: catalog.paths,
          articles: catalog.articles,
          redirects: catalog.redirects,
        };
      })(),
    );
  }

  @Get('redirects/resolve')
  @UseGuards(OptionalApiKeyOrPublicGuard, RateLimitGuard)
  @RequireApiKeyScopes('content:read')
  @RateLimit('public_catalog')
  @Header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
  @ApiOperation({
    summary: 'Resolve a historical or legacy slug redirect in O(1)',
  })
  @ApiQuery({ name: 'slug', required: true, maxLength: 512 })
  @ApiOkResponse({ type: ResolveRedirectResponseDto })
  resolveRedirect(
    @Query('slug') slug: unknown,
  ): Promise<ResolveRedirectResponseDto> {
    return withContentProblems(this.catalog.resolveRedirect(slug));
  }

  @Get(':slug')
  @UseGuards(OptionalApiKeyOrPublicGuard)
  @RequireApiKeyScopes('content:read')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get a published content document by slug' })
  @ApiParam({
    name: 'slug',
    description:
      'URL-encoded canonical article route slug in articles/<domain>/<slug> form',
  })
  @ApiOkResponse({ type: PublicContentResponseDto })
  @ApiResponse(
    problemDetailsResponse(
      400,
      'Invalid canonical article route (code: invalid_content_route; retryable: false; message: The article route must match articles/<domain>/<slug>.)',
    ),
  )
  @ApiNotFoundResponse(
    problemDetailsResponse(404, 'Published content was not found'),
  )
  getPublished(
    @Param('slug') slug: string,
    @Req() request?: Request & ApiKeyAuthenticatedRequest,
  ): Promise<PublicContentResponseDto> {
    return withContentProblems(
      (async () => {
        const published = await this.catalog.findPublishedBySlug(
          slug,
          request?.apiKeyPrincipal?.orgId,
        );
        if (!published) throw new ContentItemNotFoundError();
        return toPublicContentResponse(published);
      })(),
    );
  }
}

function toPublicContentSearchItem(
  published: PublishedContentRecord,
): PublicContentSearchItemResponseDto {
  return {
    contentId: published.contentId,
    contentKey: published.contentKey,
    contentType: published.contentType,
    slug: published.slug,
    publishedRevisionId: published.revisionId,
    title: published.document.title,
    description: published.document.description,
    publishedAt: published.publishedAt.toISOString(),
  };
}

function toPublicContentResponse(
  published: PublishedContentRecord,
): PublicContentResponseDto {
  return {
    contentId: published.contentId,
    contentKey: published.contentKey,
    contentType: published.contentType,
    slug: published.slug,
    publishedRevisionId: published.revisionId,
    document: published.document,
    seo: {
      title: published.document.title,
      description: published.document.description,
    },
    publishedAt: published.publishedAt.toISOString(),
  };
}
