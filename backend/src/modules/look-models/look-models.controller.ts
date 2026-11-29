import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

import { IMAGE_TO_3D, type ImageTo3dProvider } from './image-to-3d.provider';
import { LookModelsService } from './look-models.service';
import { LookSolidsService, type LookSolid } from './look-solids.service';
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

export class BuildLookSolidDto {
  @ApiProperty({ type: [Number], minItems: 3, maxItems: 3, description: 'The stated overall size in millimetres: length, width, height. A generated model has no size of its own.' })
  @IsArray()
  @ArrayMinSize(3)
  @ArrayMaxSize(3)
  @IsNumber({}, { each: true })
  @Min(0.1, { each: true })
  @Max(100_000, { each: true })
  sizeMm!: number[];

  @ApiPropertyOptional({ maxLength: 120, description: "The part's name or number, for the file's name." })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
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

/**
 * A part's 3D model rebuilt as a solid the analysis can read. Its own resource: the answer is a STEP file's content, which the caller
 * uploads as the part's model like any other. Nothing is saved and nothing of the part is changed here.
 */
@ApiTags('Look models')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'bom-items/:id/look-solids', version: '1' })
export class LookSolidsController {
  constructor(private readonly solids: LookSolidsService) {}

  @Post()
  @HttpCode(200) // the solid, answered in full; nothing is created
  @Throttle({ default: { limit: 20, ttl: 60_000 } }) // heavy: the CAD engine cuts and rebuilds a mesh of a few hundred thousand triangles
  @ApiOperation({ summary: "Rebuild the part's ready 3D model as a solid with true faces, at the stated size (a STEP file, base64, with its measurements and round holes)." })
  @ApiResponse({ status: 409, description: 'look_not_ready: the part has no ready 3D model' })
  @ApiResponse({ status: 422, description: 'not_a_stack (a dome, a free-form body) or look_not_rebuilt' })
  build(
    @Param('id', ParseUUIDPipe) id: string, @Body() dto: BuildLookSolidDto, @CurrentUser() user: { id: string }, @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<LookSolid> {
    return this.solids.build(id, dto.sizeMm, dto.name, { userId: user.id, organizationId, token });
  }
}

/**
 * Whether this server can make a 3D model from a picture at all. The New page asks before a conversation creates anything: with a
 * generator it creates the part at once, so its model is shown before the questions; with none it creates nothing before the
 * questions are answered, as it always did.
 */
@ApiTags('Look models')
@ApiBearerAuth()
@OrgRole('viewer')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'look-models', version: '1' })
export class LookSetupController {
  constructor(@Inject(IMAGE_TO_3D) private readonly provider: ImageTo3dProvider | null) {}

  @Get('setup')
  @ApiOperation({ summary: 'Whether a 3D model generator is set up on this server.' })
  setup(): { enabled: boolean } {
    return { enabled: this.provider !== null };
  }
}
