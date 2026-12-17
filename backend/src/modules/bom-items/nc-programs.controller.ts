import { BadRequestException, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';

import { NC_PROGRAM_MAX_BYTES, NcProgramService, type NcProgramView, type NcSetupsView } from './services/nc-program.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A part's NC programs (a Mastercam post, or any Fanuc-style G-code), each timed as a machine runs it by the CAD engine: the CAM way of
 * finding the part's cycle time, beside the costing calculators. The time is kept with the part; it changes no cost.
 */
@ApiTags('BOM Items')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('member')
@Controller({ path: 'bom-items/:id/nc-programs', version: '1' })
export class NcProgramsController {
  constructor(private readonly programs: NcProgramService) {}

  @OrgRole('viewer')
  @Get()
  @ApiOperation({ summary: "The part's NC programs, newest first, each with the machine it was timed on and its time by operation and by tool" })
  async list(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<{ programs: NcProgramView[] }> {
    return { programs: await this.programs.list(id, user.id, token) };
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } }) // a long program is a minute of the engine's time
  @Post()
  @ApiOperation({ summary: "Keep an NC program (multipart field `file`) with the part and time it on the part's applied machine, or on `machineId` (an HR Rates machine record)" })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: NC_PROGRAM_MAX_BYTES } }))
  async add(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query('machineId') machineId: string | undefined,
    @CurrentUser() user: { id: string },
    @CurrentOrganization() organizationId: string,
    @AccessToken() token: string,
  ): Promise<NcProgramView> {
    if (!file) throw new BadRequestException('file is required');
    if (machineId !== undefined && !UUID.test(machineId)) throw new BadRequestException('machineId must be a machine record id');
    return this.programs.add({ id, userId: user.id, organizationId, token }, file, machineId);
  }

  @Delete(':programId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take an NC program away from the part, with its time and its file' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('programId', ParseUUIDPipe) programId: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
  ): Promise<void> {
    await this.programs.remove({ id, userId: user.id, token }, programId);
  }
}

/**
 * The part's NC programs generated from its 3D model (a resource of their own: the API's routes are nouns). Creating them plans the
 * setups on the CAD engine and keeps one timed program per setup, replacing the part's earlier generated ones.
 */
@ApiTags('BOM Items')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('member')
@Controller({ path: 'bom-items/:id/generated-nc-programs', version: '1' })
export class GeneratedNcProgramsController {
  constructor(private readonly programs: NcProgramService) {}

  @Throttle({ default: { limit: 6, ttl: 60_000 } }) // planning every setup of a large part is minutes of the engine's time
  @Post()
  @ApiOperation({ summary: "Generate NC programs from the part's 3D model, one per setup, and time them on the part's applied machine or on `machineId`; they replace the part's earlier generated programs" })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('machineId') machineId: string | undefined,
    @CurrentUser() user: { id: string },
    @CurrentOrganization() organizationId: string,
    @AccessToken() token: string,
  ): Promise<{ programs: NcProgramView[] }> {
    if (machineId !== undefined && !UUID.test(machineId)) throw new BadRequestException('machineId must be a machine record id');
    return { programs: await this.programs.generate({ id, userId: user.id, organizationId, token }, machineId) };
  }
}

/**
 * The toolpaths of all the part's generated setups, in setup order, for the 3D viewer to play one after another (one engine call, not
 * one a setup).
 */
@ApiTags('BOM Items')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('viewer')
@Controller({ path: 'bom-items/:id/nc-toolpaths', version: '1' })
export class NcToolpathsController {
  constructor(private readonly programs: NcProgramService) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get()
  @ApiOperation({ summary: "The toolpaths of all the part's generated NC programs, in setup order, each with its program's id: one engine call for every setup" })
  async list(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    return this.programs.toolpaths({ id, userId: user.id, token });
  }
}

/**
 * A milled part's setups on its machine: what the machine runs, one program a clamping. The part is planned a side at a time, the same
 * for every machine; a machine reaches some of those sides in one clamping (from its own axes) and cuts them together, a tool loaded
 * once for the sides it is used on and the table turned between them. Each setup is shown as a program is, with the engine's time of it.
 */
@ApiTags('BOM Items')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('viewer')
@Controller({ path: 'bom-items/:id/nc-setups', version: '1' })
export class NcSetupsController {
  constructor(private readonly programs: NcProgramService) {}

  private static machine(machineId: string | undefined): string | undefined {
    if (machineId !== undefined && !UUID.test(machineId)) throw new BadRequestException('machineId must be a machine record id');
    return machineId;
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } }) // a part not yet timed in this machine's setups is timed first
  @Get()
  @ApiOperation({ summary: "The part's setups on its applied machine, or on `machineId`, in the order they are run: each with the sides it cuts and the time of its one NC program by operation and by tool. None when the part's programs are not planned from its 3D model" })
  async list(
    @Param('id', ParseUUIDPipe) id: string, @Query('machineId') machineId: string | undefined,
    @CurrentUser() user: { id: string }, @AccessToken() token: string,
  ): Promise<NcSetupsView> {
    return this.programs.setups({ id, userId: user.id, token }, NcSetupsController.machine(machineId));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('toolpaths')
  @ApiOperation({ summary: "The toolpaths of the part's setups for the 3D viewer, one a setup in the order they are run, in the model's coordinates: one engine call for all of them" })
  async toolpaths(
    @Param('id', ParseUUIDPipe) id: string, @Query('machineId') machineId: string | undefined,
    @CurrentUser() user: { id: string }, @AccessToken() token: string,
  ): Promise<{ toolpaths: { programId: string; toolpath: Record<string, unknown> }[] }> {
    return this.programs.setupToolpaths({ id, userId: user.id, token }, NcSetupsController.machine(machineId));
  }

  // After `toolpaths`: that word is no setup's number. The program is the setup's own resource (docs/API.md: two levels of nesting).
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get(':number')
  @ApiOperation({ summary: "One setup by its number: its NC program as text, written from the sides it cuts when it is asked for, with every operation of the setup in the order it runs and the table's turns between sides" })
  async program(
    @Param('id', ParseUUIDPipe) id: string, @Param('number', ParseIntPipe) number: number, @Query('machineId') machineId: string | undefined,
    @CurrentUser() user: { id: string }, @AccessToken() token: string,
  ): Promise<{ fileName: string; gcode: string }> {
    return this.programs.setupProgram({ id, userId: user.id, token }, number, NcSetupsController.machine(machineId));
  }
}

/** A kept NC program by its own id: its toolpath for the 3D viewer (a top-level route, by the API's nesting rule). */
@ApiTags('BOM Items')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('viewer')
@Controller({ path: 'nc-programs', version: '1' })
export class NcProgramToolpathController {
  constructor(private readonly programs: NcProgramService) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':programId/toolpath')
  @ApiOperation({ summary: "A kept NC program's toolpath for the 3D viewer: runs of rapid or cutting motion by operation, each point with the machine time the tool reaches it, in the program's own coordinates" })
  async toolpath(@Param('programId', ParseUUIDPipe) programId: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<Record<string, unknown>> {
    return this.programs.toolpath({ userId: user.id, token }, programId);
  }
}
