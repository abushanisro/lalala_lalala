import {
  BadRequestException, Controller, HttpCode, HttpStatus, Logger, PayloadTooLargeException, Post, ServiceUnavailableException, StreamableFile, UnprocessableEntityException,
  UnsupportedMediaTypeException, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { isAxiosError } from 'axios';
import { memoryStorage } from 'multer';

import { OrgRole } from '../../common/authz/authz-policy';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';
import { MeshTooLargeError, StepConverterService } from './services/step-converter.service';

/** What a STEP file starts with (ISO 10303-21): a file that does not is no STEP file, whatever its name says. */
const STEP_HEADER = 'ISO-10303-21;';

/** A file meant to be previewed as a STEP model: by its name, and by its first bytes. */
export function isStepUpload(name: string, bytes: Buffer): boolean {
  return /\.(step|stp)$/i.test(name) && bytes.subarray(0, 64).toString('latin1').trimStart().startsWith(STEP_HEADER);
}

/**
 * A 3D model to look at before anything is created: a STEP file added to the New page's prompt, made into the triangle mesh a browser
 * draws (binary STL) by the CAD engine, and answered at once. Nothing is stored and no part is made; the file is only read. It is the
 * same conversion a part's own model goes through (StepConverterService), so the preview is what the part will show.
 */
@ApiTags('CAD previews')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'cad-previews', version: '1' })
export class CadPreviewsController {
  private readonly logger = new Logger(CadPreviewsController.name);

  constructor(private readonly converter: StepConverterService) {}

  @Post()
  @HttpCode(HttpStatus.OK) // the mesh, answered in full; nothing is created
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) // heavy: the CAD engine reads and meshes the whole model
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_CAD_FILE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'The 3D mesh (binary STL) of a STEP file, to preview it before anything is created. Nothing is stored.' })
  @ApiResponse({ status: 200, description: 'The mesh, model/stl' })
  @ApiResponse({ status: 415, description: 'Not a STEP file' })
  @ApiResponse({ status: 422, description: 'The CAD engine could not read the file' })
  async preview(@UploadedFile() file: Express.Multer.File | undefined): Promise<StreamableFile> {
    if (!file) throw new BadRequestException({ code: 'no_file', message: 'Attach the STEP file as "file".' });
    if (!isStepUpload(file.originalname, file.buffer)) {
      throw new UnsupportedMediaTypeException({ code: 'not_step', message: 'Only a STEP file (.step, .stp) can be previewed as a 3D model.' });
    }
    let mesh: Buffer;
    try {
      mesh = await this.converter.convertStepToStl(file.buffer, file.originalname);
    } catch (error) {
      if (error instanceof MeshTooLargeError) throw new PayloadTooLargeException({ code: 'mesh_too_large', message: 'This model is too large to preview in the browser.' });
      const status = isAxiosError(error) ? error.response?.status : undefined;
      // A verdict on the file itself is final; anything else (the engine down, busy or slow) may pass on a second try.
      if (status !== undefined && status >= 400 && status < 500) {
        throw new UnprocessableEntityException({ code: 'unreadable_step', message: 'The CAD engine could not read this STEP file.' });
      }
      this.logger.warn(`a STEP preview was not made: ${error instanceof Error ? error.message : String(error)}`);
      throw new ServiceUnavailableException({ code: 'engine_unavailable', message: 'The 3D preview could not be made just now. Try again in a moment.' });
    }
    return new StreamableFile(mesh, { type: 'model/stl', disposition: 'inline; filename="preview.stl"', length: mesh.length });
  }
}
