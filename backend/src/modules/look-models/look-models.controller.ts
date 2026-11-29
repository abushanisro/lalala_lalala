import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsOptional } from 'class-validator';

import { LookModelsService } from './look-models.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

import type { LookState } from './look-model';

export class MakeLookDto {
  @ApiPropertyOptional({ description: 'Make a new look although one of the same picture is ready. The earlier look is replaced when the new one is ready.' })
  @IsOptional()
  @IsBoolean()
  again?: boolean;
}

/**
 * A part's look: a 3D mesh made from the part's picture by an open image-to-3D model on our own machines, shown beside the part's
 * cost. It is a picture in three dimensions, not a measurement: nothing of it is costed, and making one changes nothing of the part.
 */
@ApiTags('Look models')
@ApiBearerAuth()
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'bom-items/:id/look-models', version: '1' })
export class LookModelsController {
  constructor(private readonly looks: LookModelsService) {}

  @Post()
  @HttpCode(200) // the look as it stands now, answered in full: one being made, or the ready one handed out again
  @OrgRole('member')
  @Throttle({ default: { limit: 20, ttl: 60_000 } }) // each one is minutes of the generator's time
  @ApiOperation({ summary: "Make the part's 3D look from its stored picture (PNG or JPEG). Answers at once; the look is ready minutes later." })
  @ApiResponse({ status: 200, description: 'The look being made, or the ready look of the same picture (reused)' })
  @ApiResponse({ status: 409, description: 'look_no_picture or look_picture_too_large' })
  @ApiResponse({ status: 429, description: "look_daily_limit: the organization's looks for the day are used" })
  @ApiResponse({ status: 503, description: 'LOOK_MODELS_OFF, look_generator_unreachable or look_generator_busy' })
  make(
    @Param('id', ParseUUIDPipe) id: string, @Body() dto: MakeLookDto, @CurrentUser() user: { id: string }, @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<LookState & { reused: boolean }> {
    return this.looks.make(id, { userId: user.id, organizationId, token }, dto?.again === true);
  }

  @Get('latest')
  @OrgRole('viewer')
  @ApiOperation({ summary: "The part's look as it stands: the ready mesh (a link good for an hour), and the newest asking while it is being made or when it failed." })
  latest(
    @Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string,
  ): Promise<LookState> {
    return this.looks.latest(id, { userId: user.id, organizationId, token });
  }
}
