import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { FastifyRequest } from 'fastify';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  ApiCommonErrors,
  ApiPaginatedResponse,
  ApiUnpaginatedListResponse,
  ListResponseDto,
  toCursorListResponse,
  toUnpaginatedListResponse,
} from '@nestjs-fastify-nx/contracts';
import { CurrentUser, Roles, type AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { RequirePermission } from '@nestjs-fastify-nx/infra/authorization';
import { PERMISSIONS, PLATFORM_ROLES } from '@nestjs-fastify-nx/shared';
import { ListPublishedTermsQuery } from './list-published-terms';
import { ListDraftTermsQuery } from './list-draft-terms';
import { GetLatestTermQuery } from './get-latest-term';
import { ListMyTermAcceptancesQuery } from './list-my-term-acceptances';
import { CreateTermCommand } from './create-term';
import { PublishTermCommand } from './publish-term';
import { AcceptTermCommand } from './accept-term';
import { TERM_TYPE, TERM_TYPES, type TermType } from './term.entity';
import {
  CreateTermDto,
  ListTermsFilterDto,
  TermAcceptanceResponseDto,
  TermResponseDto,
} from './terms.dto';

const TERMS_PATH = '/api/v1/terms';
const DRAFTS_PATH = '/api/v1/terms/drafts';
const ACCEPTANCES_PATH = '/api/v1/terms/acceptances';

@ApiTags('terms')
@Controller('terms')
@ApiCookieAuth('session')
export class TermsController {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly commandBus: CommandBus,
  ) {}

  @Get()
  @RequirePermission(PERMISSIONS.TERM_READ)
  @ApiOperation({
    summary: 'List published legal documents',
    description:
      'Cursor-paginated, newest publication first. Unpublished drafts are never exposed here. To read the current version of one document, use `GET /terms/{type}/latest`.',
  })
  @ApiPaginatedResponse(TermResponseDto, {
    description: 'Cursor-paginated list of published terms.',
  })
  @ApiCommonErrors()
  async list(@Query() filter: ListTermsFilterDto): Promise<ListResponseDto<TermResponseDto>> {
    const { data, hasMore, lastCursor } = await this.queryBus.execute(
      new ListPublishedTermsQuery(filter.limit, filter.startingAfter),
    );

    return toCursorListResponse({ url: TERMS_PATH, items: data, hasMore, lastCursor });
  }

  @Get('acceptances')
  @RequirePermission(PERMISSIONS.TERM_READ)
  @ApiOperation({
    summary: 'List the versions the caller has accepted',
    description:
      'Used by a client to decide whether to prompt for re-acceptance after a new version is published.',
  })
  @ApiUnpaginatedListResponse(TermAcceptanceResponseDto, {
    description: 'The caller’s acceptances. Not paginated.',
  })
  @ApiCommonErrors()
  async acceptances(
    @CurrentUser() user: AuthenticatedSession,
  ): Promise<ListResponseDto<TermAcceptanceResponseDto>> {
    const result = await this.queryBus.execute(new ListMyTermAcceptancesQuery(user.userId));

    return toUnpaginatedListResponse(ACCEPTANCES_PATH, result.data);
  }

  @Get('drafts')
  @Roles(PLATFORM_ROLES.ADMIN)
  @ApiOperation({
    summary: 'List the draft versions',
    description:
      'Cursor-paginated, newest first. Use it to find the id of a draft before you publish it.',
  })
  @ApiPaginatedResponse(TermResponseDto, { description: 'Cursor-paginated list of draft terms.' })
  @ApiCommonErrors()
  async drafts(@Query() filter: ListTermsFilterDto): Promise<ListResponseDto<TermResponseDto>> {
    const { data, hasMore, lastCursor } = await this.queryBus.execute(
      new ListDraftTermsQuery(filter.limit, filter.startingAfter),
    );

    return toCursorListResponse({ url: DRAFTS_PATH, items: data, hasMore, lastCursor });
  }

  @Get(':type/latest')
  @RequirePermission(PERMISSIONS.TERM_READ)
  @ApiOperation({ summary: 'Read the newest published version of one document' })
  @ApiParam({ name: 'type', enum: TERM_TYPES })
  @ApiOkResponse({ type: TermResponseDto, description: 'Latest published version.' })
  @ApiCommonErrors({ validation: true, notFound: true })
  latest(@Param('type', new ParseEnumPipe(TERM_TYPE)) type: TermType): Promise<TermResponseDto> {
    return this.queryBus.execute(new GetLatestTermQuery(type));
  }

  @Post()
  @Roles(PLATFORM_ROLES.ADMIN)
  @ApiOperation({
    summary: 'Create a new version of a legal document',
    description:
      'Versions are immutable once created — publish a new version rather than editing a published one.',
  })
  @ApiCreatedResponse({ type: TermResponseDto, description: 'Version created.' })
  @ApiCommonErrors({ validation: true, conflict: true, payloadTooLarge: true })
  create(
    @CurrentUser() user: AuthenticatedSession,
    @Body() dto: CreateTermDto,
  ): Promise<TermResponseDto> {
    return this.commandBus.execute(
      new CreateTermCommand({
        userId: user.userId,
        type: dto.type,
        version: dto.version,
        content: dto.content,
        publish: dto.publish,
      }),
    );
  }

  @Post(':id/publish')
  @Roles(PLATFORM_ROLES.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Publish a draft version',
    description:
      'Idempotent: publishing an already-published version keeps its original date, because when a document became binding is a legal fact.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Term id (UUID v7).' })
  @ApiOkResponse({ type: TermResponseDto, description: 'Version published.' })
  @ApiCommonErrors({ notFound: true })
  publish(
    @CurrentUser() user: AuthenticatedSession,
    @Param('id', new ParseUUIDPipe({ version: '7' })) id: string,
  ): Promise<TermResponseDto> {
    return this.commandBus.execute(new PublishTermCommand(user.userId, id));
  }

  @Post(':id/accept')
  @RequirePermission(PERMISSIONS.TERM_ACCEPT)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Record that the caller accepted a version',
    description:
      'Idempotent: re-accepting keeps the first timestamp, so a retried request cannot rewrite when consent was given. Accepting an unpublished version answers 409.',
  })
  @ApiParam({ name: 'id', format: 'uuid', description: 'Term id (UUID v7).' })
  @ApiNoContentResponse({ description: 'Acceptance recorded.' })
  @ApiCommonErrors({ notFound: true, conflict: true })
  accept(
    @CurrentUser() user: AuthenticatedSession,
    @Param('id', new ParseUUIDPipe({ version: '7' })) id: string,
    @Req() request: FastifyRequest,
  ): Promise<void> {
    return this.commandBus.execute(new AcceptTermCommand(user.userId, id, request.ip ?? null));
  }
}
