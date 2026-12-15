import { BadRequestException, Body, Controller, Get, HttpCode, HttpException, Param, Post, Res, UploadedFile, UploadedFiles, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';

import { MAX_DRAWING_BYTES } from './drawing-reading';
import type { DrawingModelView } from './drawing-model';
import type { GeometryState } from './geometry-state';
import { DrawingModelsService } from './drawing-models.service';
import { DrawingReadingsService, ReaderLeftError, type DrawingReadingResult, type DrawingSizesResult } from './drawing-readings.service';
import { PartDrawingReadService } from './part-drawing-read.service';
import { IntakeAnswersService, type IntakeAnswer } from './intake-answers.service';
import { IntakeBriefsService, type IntakeBriefResult } from './intake-briefs.service';
import { IntakePicksService, type IntakePicks } from './intake-picks.service';
import { IntakePlansService } from './intake-plans.service';
import { IntakeProcessOptionsService, type IntakeProcessOptions } from './intake-process-options.service';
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

/**
 * Reads an engineering drawing or a picture of a part with the vision model. A reading is made, not stored: the person checks it
 * before a project, a BOM or a part is created from it. A reading is facts about the part (its material, its stated size, its notes):
 * no 3D model is made from it. It spends the caller's AI budget (429 when used up, 503 when AI is off).
 */

/**
 * One event of a stream. `<` is written as its JSON escape (the value read back is the same), so a stream that is ever opened as a
 * page holds no markup: what a person typed or a drawing printed is in these events.
 */
const eventLine = (event: unknown): string => `data: ${JSON.stringify(event).replace(/</g, '\\u003c')}\n\n`;
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'drawing-readings', version: '1' })
export class DrawingReadingsController {
  constructor(private readonly readings: DrawingReadingsService, private readonly partReads: PartDrawingReadService, private readonly models: DrawingModelsService) {}

  /** Reads the stored drawing of a part that has no 3D model, keeps the reading with it and measures the part from it. */
  @Post('parts/:id/readings')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({ summary: "Read a 3D-less part's stored drawing, keep the reading with the part and measure its volume, area and size from it." })
  readPart(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.readAndMeasure(id, { userId: user.id, organizationId, accessToken: token, spentOn });
  }

  /**
   * Reads the machined features of a part that has no 3D model off its stored drawing, and what the drawing leaves open as questions with
   * options; keeps them with the part's reading and measures it again with them. The New page calls it once the part has its drawing.
   */
  @Post('parts/:id/machining')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({ summary: "Read a 3D-less part's machined features (pockets, slots, steps, keyways, flats, grooves) and the drawing's open questions off its stored drawing, keep them with the part and measure it again." })
  readPartMachining(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.readMachiningAndMeasure(id, { userId: user.id, organizationId, accessToken: token, spentOn });
  }

  /**
   * Interprets the stored PDF drawing of a part that has no 3D model by the ids of its sheet: which view is which, the body's form, and the
   * printed dimensions that size and place each feature (stage 2 of a solid from the drawing). Nothing is kept and no solid is built.
   */
  @Post('parts/:id/interpretation')
  @HttpCode(200)
  @SpendsAi()
  @ApiOperation({ summary: "Interpret a 3D-less part's stored PDF drawing by the ids of its sheet: views, body form, and the printed dimensions of each feature, with what an engineer must review." })
  interpretPart(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ) {
    return this.partReads.interpret(id, { userId: user.id, organizationId, accessToken: token, spentOn });
  }

  /** Where the part's geometry comes from: its own CAD model, a solid built from its drawing (verified, or approved by whom and when), or its drawing alone. */
  @Get('parts/:id/geometry')
  @OrgRole('viewer')
  @ApiOperation({ summary: "Where a part's geometry comes from: native (its own CAD model), reconstructed (built from its drawing: verified or approved, with the build and the approver), or drawing_only." })
  partGeometry(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
  ): Promise<GeometryState> {
    return this.models.geometryOf(id, { userId: user.id, accessToken: token });
  }

  /** The latest solid built from the part's PDF drawing: building, verified, waiting for an engineer, or why none was built. Null: none. */
  @Get('parts/:id/model')
  @OrgRole('viewer')
  @ApiOperation({ summary: "The latest solid built from a part's PDF drawing: its status, what was checked against the drawing, what an engineer must look at, and a link to its STEP file." })
  partModel(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<DrawingModelView | null> {
    return this.models.latest(id, { userId: user.id, organizationId, accessToken: token });
  }

  /**
   * Starts building the part's solid from its stored PDF drawing (its sheet read, interpreted by its ids, the body built and measured
   * against the sheet); answers at once with the build `building`. A verified solid becomes the part's 3D model and the part is costed
   * from it; any other waits for an engineer, and the part keeps its drawing-measured cost.
   */
  @Post('parts/:id/model')
  @HttpCode(202)
  @SpendsAi()
  @ApiOperation({ summary: "Start building a part's solid from its stored PDF drawing; a verified solid becomes the part's 3D model, any other waits for an engineer's approval." })
  buildPartModel(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingModelView> {
    return this.models.build(id, { userId: user.id, organizationId, accessToken: token, spentOn });
  }

  /** An engineer's approval of the part's latest solid from its drawing that waits for review: it becomes the part's 3D model (audited). */
  @Post('parts/:id/model-approvals')
  @HttpCode(200)
  @ApiOperation({ summary: "Approve the solid built from a part's drawing that the verifier left for review: it becomes the part's 3D model and the part is costed from it." })
  approvePartModel(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<DrawingModelView> {
    return this.models.approve(id, { userId: user.id, organizationId, accessToken: token });
  }

  /** The overall size a 3D-less part most likely has, worked out from its stored drawing: costing it again offers these when its size is asked. */
  @Post('parts/:id/sizes')
  @HttpCode(200) // estimates, answered in full: nothing is kept
  @SpendsAi()
  @ApiOperation({ summary: "Estimate the overall size of a 3D-less part from its stored drawing, when the drawing does not dimension it: up to three sizes, the likeliest first, each with why." })
  sizePart(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingSizesResult> {
    return this.partReads.estimateSizes(id, { userId: user.id, organizationId, accessToken: token, spentOn });
  }

  /** The same estimates for a drawing that is not a part's yet: the New page asks a part's size before it creates the part. */
  @Post('sizes')
  @HttpCode(200) // estimates, answered in full: nothing is created
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Estimate the overall size of the part on one drawing (PNG, JPEG, WebP, GIF or PDF) that does not dimension it: up to three sizes, the likeliest first, each with why.' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_DRAWING_BYTES } }))
  size(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingSizesResult> {
    if (!file) throw new BadRequestException({ code: 'no_file', message: 'Attach the drawing as "file".' });
    return this.readings.estimateSizes(file, { userId: user.id, organizationId, accessToken: token, spentOn }, typeof body.note === 'string' ? body.note : undefined);
  }

  @Post()
  @HttpCode(200) // a reading, answered in full: nothing is created
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read one drawing (PNG, JPEG, WebP, GIF or PDF): part, material, overall shape, holes, tolerances, and what could not be read.' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_DRAWING_BYTES } }))
  read(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<DrawingReadingResult> {
    if (!file) throw new BadRequestException({ code: 'no_file', message: 'Attach the drawing as "file".' });
    return this.readings.read(file, { userId: user.id, organizationId, accessToken: token, spentOn }, typeof body.note === 'string' ? body.note : undefined);
  }

  /**
   * The same reading, as an event stream the person can follow: `thinking` events carry the model's summarized reasoning as it is
   * written, then one `reading` event the result (as POST /drawing-readings answers it) or one `error` event what went wrong.
   */
  @Post('streams')
  @HttpCode(200) // a reading, streamed: nothing is created
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: "Read one drawing as an event stream: the model's summarized reasoning as it is written (thinking), then the reading (reading) or what went wrong (error)." })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_DRAWING_BYTES } }))
  async readStreamed(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { note?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
    @Res() res: Response,
  ): Promise<void> {
    if (!file) throw new BadRequestException({ code: 'no_file', message: 'Attach the drawing as "file".' });
    const emit = (event: Record<string, unknown>) => { if (!res.writableEnded && !res.destroyed) res.write(eventLine(event)); };
    const ping = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n'); }, 15_000);
    // The stream closing before its answer was written is the reader leaving: the reading stops at its next sheet (ReaderLeftError).
    const left = new AbortController();
    res.on('close', () => { if (!res.writableEnded) left.abort(); });
    try {
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      const result = await this.readings.read(
        file, { userId: user.id, organizationId, accessToken: token, spentOn }, typeof body.note === 'string' ? body.note : undefined,
        (text) => { emit({ type: 'thinking', text }); }, left.signal,
      );
      emit({ type: 'reading', result });
    } catch (failure) {
      if (failure instanceof ReaderLeftError) return;   // nobody is there to tell
      // The answer has begun, so a failure is said as an event: its own words when it is one of ours, never an internal message.
      const known = failure instanceof HttpException ? failure.getResponse() : null;
      const message = typeof known === 'object' && known !== null && typeof (known as { message?: unknown }).message === 'string'
        ? (known as { message: string }).message : failure instanceof HttpException ? failure.message : 'The drawing could not be read.';
      emit({ type: 'error', status: failure instanceof HttpException ? failure.getStatus() : 500, message });
    } finally {
      clearInterval(ping);
      res.end();
    }
  }
}

/** The most files one question may carry (a zip counts as one). */
const MAX_ASK_FILES = 25;

/**
 * "Ask" on the intake page: one question, about the attached drawing or picture when there is one, answered in words. An answer is
 * made, not stored, and nothing is created from it. It spends the caller's AI budget (429 when used up, 503 when AI is off).
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-answers', version: '1' })
export class IntakeAnswersController {
  constructor(private readonly answers: IntakeAnswersService) {}

  @Post()
  @HttpCode(200) // an answer, given in full: nothing is created
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Answer one question about what is attached: drawings or pictures (PNG, JPEG, WebP, GIF, PDF), STEP or Parasolid files, or a zip of them. No cost figures; nothing is created.' })
  @UseInterceptors(FilesInterceptor('file', MAX_ASK_FILES, { storage: cappedMemoryStorage(), limits: { fileSize: MAX_CAD_FILE_BYTES } }))
  ask(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() body: { question?: unknown; picked?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeAnswer> {
    return this.answers.ask(body.question, files ?? [], { userId: user.id, organizationId, accessToken: token, spentOn }, body.picked);
  }
}

/**
 * The processes the parts that were sent could be made by, for the review the intake page shows before it costs anything: the
 * drawings and the 3D models are read, the web is searched where a part's kind is not plain, and each part is given up to four
 * processes, the recommended one first; one this installation does not cost is marked. Suggested, not stored: the person approves,
 * and nothing is created here. It spends the caller's AI budget (429 when used up, 503 when AI is off).
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-process-options', version: '1' })
export class IntakeProcessOptionsController {
  constructor(private readonly options: IntakeProcessOptionsService) {}

  @Post()
  @HttpCode(200) // a suggestion, given in full: nothing is created
  @SpendsAi()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Suggest, for each part sent, up to four processes that could make it, the recommended one first, from the drawings and 3D models (`file`, repeated), what the person wrote (`note`) and what was read of the parts (`known`; `readings`: the drawing readings by part file, JSON, which are judged against each process by code and given to the model and to each option as its DFM). No cost figures; nothing is created.' })
  @UseInterceptors(FilesInterceptor('file', MAX_ASK_FILES, { storage: cappedMemoryStorage(), limits: { fileSize: MAX_CAD_FILE_BYTES } }))
  suggest(
    @UploadedFiles() files: Express.Multer.File[] | undefined,
    @Body() body: { note?: unknown; known?: unknown; readings?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeProcessOptions> {
    return this.options.suggest(body.note, body.known, files ?? [], { userId: user.id, organizationId, accessToken: token, spentOn }, body.readings);
  }
}

/**
 * A pick from a list for the intake page's questions: the material grades a part is most likely made of, or the listed answer a
 * person's own words mean. Picks are made, not stored, and are always choices of the list given. It spends the caller's AI budget
 * (429 when used up, 503 when AI is off).
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-picks', version: '1' })
export class IntakePicksController {
  constructor(private readonly picks: IntakePicksService) {}

  @Post()
  @HttpCode(200) // picks, given in full: nothing is created
  @SpendsAi()
  @ApiOperation({ summary: 'Pick from a list of choices: up to three likely material grades for a part ("material"), or the one a typed answer means ("answer"). No cost figures; nothing is created.' })
  pick(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakePicks> {
    return this.picks.pick(body, { userId: user.id, organizationId, accessToken: token, spentOn });
  }
}

/**
 * The name of a chat on the intake page: two words, from what was sent and what the drawing reader said. A name is made, not stored.
 * It spends the caller's AI budget (429 when used up, 503 when AI is off).
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-titles', version: '1' })
export class IntakeTitlesController {
  constructor(private readonly titles: IntakeTitlesService) {}

  @Post()
  @HttpCode(200) // a name, given in full: nothing is created
  @SpendsAi()
  @ApiOperation({ summary: 'Name a chat in two words, from what the person sent and what the drawing shows. Nothing is created.' })
  name(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeTitle> {
    return this.titles.name(body, { userId: user.id, organizationId, accessToken: token, spentOn });
  }
}

/**
 * The brief of a job on the intake page: what the person's own words already state that a cost needs (the yearly quantity, the
 * production life, the place, how it is made), so the build does not ask for it again. Made, not stored. It spends the caller's AI
 * budget (429 when used up, 503 when AI is off).
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-briefs', version: '1' })
export class IntakeBriefsController {
  constructor(private readonly briefs: IntakeBriefsService) {}

  @Post()
  @HttpCode(200) // a brief, given in full: nothing is created
  @SpendsAi()
  @ApiOperation({ summary: "Read what a cost needs out of the person's own words: yearly quantity, production life, place and how the part is made, each only when stated." })
  read(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
  ): Promise<IntakeBriefResult> {
    return this.briefs.read(body, { userId: user.id, organizationId, accessToken: token, spentOn });
  }
}

/** A quiet stream is cut by the tunnel in front of the app after a minute: a comment line keeps it open while the model thinks. */
const PLAN_PING_MS = 15_000;

/**
 * One turn of the intake planner (Plan mode): the model studies what the person wrote and their file, looks things up in the
 * organization's Master Data and on the web, and ends in a question with reasoned answers or in a written plan. Answered as an event
 * stream. Nothing is created: the page creates the part from an approved plan. It spends the caller's AI budget.
 */
@ApiTags('Drawing readings')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-plans', version: '1' })
export class IntakePlansController {
  constructor(private readonly plans: IntakePlansService) {}

  @Post()
  @HttpCode(200) // a turn of the conversation, streamed: nothing is created
  @SpendsAi() // each turn runs up to eight model calls on the server's key
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'One turn of the intake planner: lookups and web research, then a question with reasoned answers or a written plan (event stream). `state` is the JSON state of the plan; `file` the drawing or picture, when there is one.' })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_DRAWING_BYTES } }))
  async turn(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: { state?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
    @SpentOn() spentOn: AiSubject,
    @Res() res: Response,
  ): Promise<void> {
    const prepared = await this.plans.prepare(body.state, file, { userId: user.id, organizationId, accessToken: token, spentOn });
    const abort = new AbortController();
    const emit = (event: PlanEvent) => { if (!res.writableEnded) res.write(eventLine(event)); };
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, PLAN_PING_MS);
    try {
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      res.on('close', () => { if (!res.writableFinished) abort.abort(); });
      await this.plans.stream(prepared, emit, abort.signal);
    } finally {
      clearInterval(ping);
      prepared.session.close();   // stream() closes it too; this covers a failure before it ran
      res.end();
    }
  }
}
