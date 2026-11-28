import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { CostChangeService, type CheckpointView, type CostChangeResult } from './cost-change.service';
import { CostChangeDto, RestoreCheckpointDto } from './dto/cost-change.dto';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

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
