import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { CostChangeService, type CheckpointView, type CostChangeResult } from './cost-change.service';
import { CostStudioService } from './cost-studio.service';
import { CostChangeDto, RestoreCheckpointDto } from './dto/cost-change.dto';
import { StudioTurnDto } from './dto/studio-turn.dto';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';
import { SpendsAi } from '../../common/throttling/throttlers';

import type { PartFeature } from './part-features';
import type { StudioEvent } from './studio-turn';
import type { Response } from 'express';

/** How often a line is written while a tool runs and nothing is said: a silent stream is cut by the proxies in front of the API. */
const PING_MS = 15_000;

/**
 * One turn of the chat beside a part, as a stream of events (text/event-stream): the model's words as they are written, each tool
 * as a step, a change with the stored cost before and after, a question for the person, then `done` or `error`. Written straight to
 * the response, so the global response wrapper does not touch it. What can fail with a normal status (a bad body, a part that is not
 * the caller's, AI off or over budget) is raised before the stream opens. It spends the caller's AI budget.
 */
@ApiTags('Cost studio')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'cost-studio-turns', version: '1' })
export class CostStudioTurnsController {
  constructor(private readonly studio: CostStudioService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi() // each turn runs up to six model calls on the server's key
  @ApiOperation({ summary: "One turn of the chat beside a part: answers about its cost and changes its cost's inputs (event stream)." })
  async turn(
    @Body() dto: StudioTurnDto, @CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string, @Res() res: Response,
  ): Promise<void> {
    const prepared = await this.studio.prepare(dto, { userId: user.id, organizationId, accessToken: token });
    const abort = new AbortController();
    const emit = (event: StudioEvent) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`); };
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, PING_MS);
    try {
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      res.on('close', () => { if (!res.writableFinished) abort.abort(); });
      await this.studio.stream(dto, prepared, emit, abort.signal);
    } finally {
      clearInterval(ping);
      prepared.session.close();   // stream() closes it too; this covers a failure before it ran
      res.end();
    }
  }
}

/**
 * A change to the inputs of a part's cost, made from the chat beside the part: the inputs are kept as a checkpoint, written through
 * the services that own them, and one Apply has the cost engines compute the cost again. The body holds inputs only (no cost, price
 * or rate); the answer's cost before and after is read from the stored cost table.
 */
@ApiTags('Cost studio')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'cost-studio-changes', version: '1' })
export class CostStudioChangesController {
  constructor(private readonly changes: CostChangeService) {}

  @Post()
  @HttpCode(200) // the outcome of the change, answered in full
  @ApiOperation({ summary: "Change inputs of a part's cost (material, quantity, life, batch, place, process settings, own calculator values) and apply once; undoable." })
  @ApiResponse({ status: 200, description: 'The checkpoint to undo it by, the applied revision, and the cost before and after as stored' })
  @ApiResponse({ status: 409, description: 'analysis_not_ready, scenario_revision_conflict or scenario_apply_in_progress' })
  change(@Body() dto: CostChangeDto, @CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string): Promise<CostChangeResult> {
    const { bomItemId, expectedRevision, ...change } = dto;
    return this.changes.change(bomItemId, change, { userId: user.id, organizationId, token }, expectedRevision);
  }
}

/**
 * What of a part can be shown in its 3D model: the features its analysis recognised and its faces by kind of surface, each with the
 * faces of every occurrence. The panel beside the chat lists them; the chat shows the same ones (the show_features tool).
 */
@ApiTags('Cost studio')
@ApiBearerAuth()
@OrgRole('viewer')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'cost-studio-features', version: '1' })
export class CostStudioFeaturesController {
  constructor(private readonly studio: CostStudioService) {}

  @Get()
  @ApiOperation({ summary: "A part's recognised features and its faces by kind of surface, with the faces of each occurrence in its 3D model." })
  async list(@Query('bomItemId', ParseUUIDPipe) bomItemId: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<{ features: PartFeature[] }> {
    return { features: await this.studio.features(bomItemId, { userId: user.id, accessToken: token }) };
  }
}

/** The changes of a part made from the chat that can be undone, and undoing one. */
@ApiTags('Cost studio')
@ApiBearerAuth()
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'cost-studio-checkpoints', version: '1' })
export class CostStudioCheckpointsController {
  constructor(private readonly changes: CostChangeService) {}

  @Get()
  @OrgRole('viewer')
  @ApiOperation({ summary: "A part's changes made from the chat, the newest first (at most 20, kept 30 days)." })
  list(@Query('bomItemId', ParseUUIDPipe) bomItemId: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<CheckpointView[]> {
    return this.changes.checkpoints(bomItemId, { userId: user.id, token });
  }

  @Post(':id/restorations')
  @HttpCode(200) // the outcome of the undo, answered in full
  @OrgRole('member')
  @ApiOperation({ summary: 'Undo a change: write the inputs its checkpoint kept back and apply once. Every later change of the part is undone with it.' })
  @ApiResponse({ status: 409, description: 'checkpoint_superseded (the part was changed since; send force to discard that too) or checkpoint_already_restored' })
  restore(
    @Param('id', ParseUUIDPipe) id: string, @Body() dto: RestoreCheckpointDto, @CurrentUser() user: { id: string }, @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<CostChangeResult> {
    return this.changes.restore(id, { userId: user.id, organizationId, token }, dto.force === true);
  }
}
