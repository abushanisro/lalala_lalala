import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Body, Res, UploadedFile, UseGuards, UseInterceptors, BadRequestException } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { memoryStorage } from 'multer';

import { type CadUploadRow } from './cad-upload.types';
import { CadUploadsService } from './cad-uploads.service';
import { PackDrawingReadingsService } from './pack-drawing-readings.service';
import { type CadUploadDrawingRow } from './pack-drawings.service';
import { SpentOn } from '../../common/ai/ai-subject.decorator';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';
import { SpendsAi } from '../../common/throttling/throttlers';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';
import { drawingStates } from '../drawing-readings/drawing-reading';

import type { AiSubject } from '../../common/ai/ai-budget.service';
import type { Response } from 'express';

/**
 * A drawing found in the pack: the part it is kept with (`attached`, then `bomItemId` once the parts exist), or why it is with none;
 * and what it states, once it was read (`states`), or why it has no reading (`readError`).
 */
function drawingView(row: CadUploadDrawingRow) {
  return {
    path: row.path,
    sizeBytes: row.size_bytes,
    attached: row.storage_path !== null,
    pairedWith: row.paired_name,
    pairedBy: row.paired_by,
    /** The part it is of, by the part's id in the pack's reading: how the page tells the planner whose drawing states what. */
    partKey: row.paired_definition,
    bomItemId: row.bom_item_id,
    reason: row.reason,
    states: row.reading === null || row.reading === undefined ? null : drawingStates(row.reading),
    readError: row.read_error ?? null,
  };
}

function view(row: CadUploadRow, drawings: CadUploadDrawingRow[] = []) {
  return {
    id: row.id,
    bomId: row.bom_id,
    fileName: row.file_name,
    status: row.status,
    attempts: row.attempts,
    errorCode: row.error_code,
    errorDetail: row.error_detail,
    createdItemIds: row.created_item_ids,
    /** Read before it is put in a BOM, and whether it was approved (migration 1170). */
    held: row.held,
    approvedAt: row.approved_at,
    result: row.result,
    /** The drawings the pack held beside its models (migration 1176). */
    drawings: drawings.map(drawingView),
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/** The BOM a held upload is put in. */
export class ApproveCadUploadDto {
  @ApiProperty({ format: 'uuid', description: 'The BOM the held upload is put in: one the caller can see' })
  @IsUUID()
  bomId!: string;
}

@ApiTags('CAD uploads')
@UseGuards(OrganizationContextGuard)
@ApiBearerAuth()
@OrgRole('member')
@Controller({ path: 'cad-uploads', version: '1' })
export class CadUploadsController {
  constructor(private readonly uploads: CadUploadsService, private readonly readings: PackDrawingReadingsService) {}

  @Post()
  @ApiOperation({ summary: 'Upload a .zip of STEP, Parasolid and STL files, or one STEP, Parasolid (.x_t / .x_b) or STL file; it is processed in the background' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_CAD_FILE_BYTES } }))
  async create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { bomId?: string; held?: string },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!file) throw new BadRequestException({ code: 'no_file', message: 'Attach the file as "file".' });
    // `held=true`: read first and put in a BOM when approved (the New page's chat reasons over the parts before anything is created).
    const held = body.held === 'true';
    if (!held && !body.bomId) throw new BadRequestException({ code: 'no_bom', message: 'bomId is required.' });
    if (held && body.bomId) throw new BadRequestException({ code: 'held_with_bom', message: 'A held upload names its BOM when it is approved, not before.' });
    const { upload, duplicate } = await this.uploads.create({
      fileName: file.originalname,
      bytes: file.buffer,
      ...(held ? { held } : { bomId: body.bomId }),
      userId: user.id,
      organizationId,
      token,
    });
    res.status(duplicate ? 200 : 201);
    return { ...view(upload, duplicate ? await this.uploads.drawings(upload.id, token) : []), duplicate };
  }

  @Post(':id/approvals')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Put a held upload in a BOM: its parts are created from its reading, with no second analysis' })
  @ApiResponse({ status: 409, description: 'upload_already_approved, upload_failed or upload_already_in_bom' })
  async approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ApproveCadUploadDto,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
  ) {
    return view(await this.uploads.approve(id, body.bomId, user.id, token), await this.uploads.drawings(id, token));
  }

  @Post(':id/drawing-readings')
  @HttpCode(HttpStatus.OK) // readings, answered in full: the pack's parts are not changed
  @SpendsAi()
  @ApiOperation({ summary: 'Read the drawings a pack holds beside its models, once each, and keep what each states with it. Spends the caller\'s AI budget.' })
  @ApiResponse({ status: 200, description: 'Every drawing of the pack, with what it states or why it has no reading, and a note when not all were read' })
  async readDrawings(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    const read = await this.readings.read(id, { userId: user.id, organizationId, accessToken: token, spentOn });
    return { drawings: read.drawings.map(drawingView), note: read.note };
  }

  @OrgRole('viewer')
  @Get(':id')
  @ApiOperation({ summary: 'Status of an upload: queued, running, done (with the result) or failed (with a code)' })
  async get(@Param('id', ParseUUIDPipe) id: string, @AccessToken() token: string) {
    return view(await this.uploads.get(id, token), await this.uploads.drawings(id, token));
  }
}
