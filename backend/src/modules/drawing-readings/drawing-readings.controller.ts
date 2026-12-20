import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  Post,
  Res,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';

import { MAX_DRAWING_BYTES } from './drawing-reading';
import type { PartGeometry } from './geometry-state';
import {
  DrawingReadingsService,
  ReaderLeftError,
  type DrawingReadingResult,
  type DrawingSizesResult,
} from './drawing-readings.service';
import { PartDrawingReadService } from './part-drawing-read.service';
import { IntakeAnswersService, type IntakeAnswer } from './intake-answers.service';
import { IntakeBriefsService, type IntakeBriefResult } from './intake-briefs.service';
import { IntakePicksService, type IntakePicks } from './intake-picks.service';
import { IntakePlansService } from './intake-plans.service';
import {
  IntakeProcessOptionsService,
  type IntakeProcessOptions,
} from './intake-process-options.service';
import { IntakeTitlesService, type IntakeTitle } from './intake-titles.service';
import { SpentOn } from '../../common/ai/ai-subject.decorator';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { cappedMemoryStorage } from '../../common/http/capped-memory-storage';
import { MAX_CAD_FILE_BYTES } from '../../common/upload-limits';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';
import { SpendsAi } from '../../common/throttling/throttlers';

import type { PlanEvent } from './intake-plan';
import type { AiSubject } from '../../common/ai/ai-budget.service';
import type { Response } from 'express';

const eventLine = (event: unknown): string =>
  `data: ${JSON.stringify(event).replace(/</g, '\\u003c')}\n\n`;
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'drawing-readings', version: '1' })
export class DrawingReadingsController {
  constructor(
    private readonly readings: DrawingReadingsService,
    private readonly partReads: PartDrawingReadService,
  ) {}

  @Post('parts/:id/readings')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      "Read a 3D-less part's stored drawing, keep the reading with the part and measure its volume, area and size from it.",
  })
  readPart(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.readAndMeasure(id, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }

  @Post('parts/:id/machining')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      "Read a 3D-less part's machined features (pockets, slots, steps, keyways, flats, grooves) and the drawing's open questions off its stored drawing, keep them with the part and measure it again.",
  })
  readPartMachining(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.readMachiningAndMeasure(id, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }

  @Post('parts/:id/sheet-metal')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      "Read a 3D-less sheet metal part's flat blank from its drawing's own lines, and its stock, bends, inserts and other work off the drawing, keep them with the part, store the blank as a DXF and measure the part again.",
  })
  readPartSheetMetal(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.readSheetMetalAndMeasure(id, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }

  @Get('parts/:id/geometry')
  @OrgRole('viewer')
  @ApiOperation({
    summary:
      "Where a part's geometry comes from: native (its own CAD model or board files), drawing_only (read and costed from its drawing), or none.",
  })
  partGeometry(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
  ): Promise<PartGeometry> {
    return this.partReads.geometryOf(id, { userId: user.id, accessToken: token });
  }

  @Post('parts/:id/sizes')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      'Estimate the overall size of a 3D-less part from its stored drawing, when the drawing does not dimension it: up to three sizes, the likeliest first, each with why.',
  })
  sizePart(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingSizesResult> {
    return this.partReads.estimateSizes(id, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }

  @Post('sizes')
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Estimate the overall size of the part on one drawing (PNG, JPEG, WebP, GIF or PDF) that does not dimension it: up to three sizes, the likeliest first, each with why.',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_DRAWING_BYTES },
    }),
  )
  size(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingSizesResult> {
    if (!file)
      throw new BadRequestException({
        code: 'no_file',
        message: 'Attach the drawing as "file".',
      });
    return this.readings.estimateSizes(
      file,
      { userId: user.id, organizationId, accessToken: token, spentOn },
      typeof body.note === 'string' ? body.note : undefined,
    );
  }

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Read one drawing (PNG, JPEG, WebP, GIF or PDF): part, material, overall shape, holes, tolerances, and what could not be read.',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_DRAWING_BYTES },
    }),
  )
  read(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingReadingResult> {
    if (!file)
      throw new BadRequestException({
        code: 'no_file',
        message: 'Attach the drawing as "file".',
      });
    return this.readings.read(
      file,
      { userId: user.id, organizationId, accessToken: token, spentOn },
      typeof body.note === 'string' ? body.note : undefined,
    );
  }

  @Post('streams')
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      "Read one drawing as an event stream: the model's summarized reasoning as it is written (thinking), then the reading (reading) or what went wrong (error).",
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_DRAWING_BYTES },
    }),
  )
  async readStreamed(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
    @Res() res: Response,
  ): Promise<void> {
    if (!file)
      throw new BadRequestException({
        code: 'no_file',
        message: 'Attach the drawing as "file".',
      });
    const emit = (event: Record<string, unknown>) => {
      if (!res.writableEnded && !res.destroyed) res.write(eventLine(event));
    };
    const ping = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, 15_000);
    const left = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) left.abort();
    });
    try {
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      const result = await this.readings.read(
        file,
        { userId: user.id, organizationId, accessToken: token, spentOn },
        typeof body.note === 'string' ? body.note : undefined,
        (text) => {
          emit({ type: 'thinking', text });
        },
        left.signal,
      );
      emit({ type: 'reading', result });
    } catch (failure) {
      if (failure instanceof ReaderLeftError) return;
      const known = failure instanceof HttpException ? failure.getResponse() : null;
      const message =
        typeof known === 'object' &&
        known !== null &&
        typeof (known as { message?: unknown }).message === 'string'
          ? (known as { message: string }).message
          : failure instanceof HttpException
            ? failure.message
            : 'The drawing could not be read.';
      emit({
        type: 'error',
        status: failure instanceof HttpException ? failure.getStatus() : 500,
        message,
      });
    } finally {
      clearInterval(ping);
      res.end();
    }
  }
}

const MAX_ASK_FILES = 25;

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-answers', version: '1' })
export class IntakeAnswersController {
  constructor(private readonly answers: IntakeAnswersService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Answer one question about what is attached: drawings or pictures (PNG, JPEG, WebP, GIF, PDF), STEP or Parasolid files, or a zip of them. No cost figures; nothing is created.',
  })
  @UseInterceptors(
    FilesInterceptor('file', MAX_ASK_FILES, {
      storage: cappedMemoryStorage(),
      limits: { fileSize: MAX_CAD_FILE_BYTES },
    }),
  )
  ask(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() body: { question?: unknown; picked?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeAnswer> {
    return this.answers.ask(
      body.question,
      files ?? [],
      { userId: user.id, organizationId, accessToken: token, spentOn },
      body.picked,
    );
  }
}

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-process-options', version: '1' })
export class IntakeProcessOptionsController {
  constructor(private readonly options: IntakeProcessOptionsService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Suggest, for each part sent, up to four processes that could make it, the recommended one first, from the drawings and 3D models (`file`, repeated), what the person wrote (`note`) and what was read of the parts (`known`; `readings`: the drawing readings by part file, JSON, which are judged against each process by code and given to the model and to each option as its DFM). No cost figures; nothing is created.',
  })
  @UseInterceptors(
    FilesInterceptor('file', MAX_ASK_FILES, {
      storage: cappedMemoryStorage(),
      limits: { fileSize: MAX_CAD_FILE_BYTES },
    }),
  )
  suggest(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() body: { note?: unknown; known?: unknown; readings?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeProcessOptions> {
    return this.options.suggest(
      body.note,
      body.known,
      files ?? [],
      { userId: user.id, organizationId, accessToken: token, spentOn },
      body.readings,
    );
  }
}

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-picks', version: '1' })
export class IntakePicksController {
  constructor(private readonly picks: IntakePicksService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      'Pick from a list of choices: up to three likely material grades for a part ("material"), or the one a typed answer means ("answer"). No cost figures; nothing is created.',
  })
  pick(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakePicks> {
    return this.picks.pick(body, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }
}

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-titles', version: '1' })
export class IntakeTitlesController {
  constructor(private readonly titles: IntakeTitlesService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      'Name a chat in two words, from what the person sent and what the drawing shows. Nothing is created.',
  })
  name(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeTitle> {
    return this.titles.name(body, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }
}

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-briefs', version: '1' })
export class IntakeBriefsController {
  constructor(private readonly briefs: IntakeBriefsService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({
    summary:
      "Read what a cost needs out of the person's own words: yearly quantity, production life, place and how the part is made, each only when stated.",
  })
  read(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeBriefResult> {
    return this.briefs.read(body, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
  }
}

const PLAN_PING_MS = 15_000;

@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-plans', version: '1' })
export class IntakePlansController {
  constructor(private readonly plans: IntakePlansService) {}

  @Post()
  @HttpCode(200)
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'One turn of the intake planner: lookups and web research, then a question with reasoned answers or a written plan (event stream). `state` is the JSON state of the plan; `file` the drawing or picture, when there is one.',
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_DRAWING_BYTES },
    }),
  )
  async turn(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { state?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
    @Res() res: Response,
  ): Promise<void> {
    const prepared = await this.plans.prepare(body.state, file, {
      userId: user.id,
      organizationId,
      accessToken: token,
      spentOn,
    });
    const abort = new AbortController();
    const emit = (event: PlanEvent) => {
      if (!res.writableEnded) res.write(eventLine(event));
    };
    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, PLAN_PING_MS);
    try {
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.on('close', () => {
        if (!res.writableFinished) abort.abort();
      });
      await this.plans.stream(prepared, emit, abort.signal);
    } finally {
      clearInterval(ping);
      prepared.session.close();
      res.end();
    }
  }
}
