import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { DfmService } from './dfm.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';
import { costedProcessGroups } from '../bom-items/costing/shared/core/part-family-process-group';
import { DrawingReadingError, readingFromAi } from '../drawing-readings/drawing-reading';

import type { DfmReport } from './dfm-report';

/** At most the four processes a process review offers, and one more the person typed. */
const MAX_PROCESSES = 5;

/**
 * Design-for-manufacturing reports. The drawing path judges a drawing reading alone (no part, no 3D model) against the process
 * capability, machining and material reference data. Worked when asked, nothing stored, no AI spent.
 */
@ApiTags('DFM')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'drawing-dfm-reports', version: '1' })
export class DfmController {
  constructor(private readonly dfm: DfmService) {}

  @Post()
  @HttpCode(200) // reports, worked out in full: nothing is created
  @ApiOperation({ summary: 'The 2D DFM report of a drawing reading (`reading`, as the drawing reader returns it) for each process group in `processGroups`: findings with severity, evidence, confidence and a recommendation, every check with its outcome (checks that need the 3D model are "unavailable"), and what the drawing leaves missing or in conflict. Nothing is created.' })
  async drawingReports(
    @Body() body: { reading?: unknown; processGroups?: unknown; location?: unknown },
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
  ): Promise<{ reports: DfmReport[] }> {
    let reading;
    try {
      reading = readingFromAi(body?.reading);
    } catch (e) {
      if (e instanceof DrawingReadingError) throw new BadRequestException('`reading` is not a drawing reading.');
      throw e;
    }
    if (!reading.isDrawing) throw new BadRequestException('`reading` is not of an engineering drawing.');
    const known = new Set(costedProcessGroups());
    const groups = body?.processGroups;
    if (!Array.isArray(groups) || groups.length === 0 || groups.length > MAX_PROCESSES || !groups.every((g) => typeof g === 'string' && known.has(g))) {
      throw new BadRequestException(`\`processGroups\` must list 1 to ${MAX_PROCESSES} process groups this platform costs.`);
    }
    const location = typeof body.location === 'string' ? body.location.slice(0, 60) : null;
    return { reports: await this.dfm.drawingReports(reading, groups as string[], { userId: user.id, token }, location) };
  }
}

/** A BOM item's DFM report, from its drawing's reading and its CAD analysis: worked when asked from the staged reference data, nothing stored, no AI spent. */
@ApiTags('DFM')
@ApiBearerAuth()
@OrgRole('member')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'bom-items', version: '1' })
export class PartDfmReportsController {
  constructor(private readonly dfm: DfmService) {}

  @Get(':id/dfm-reports')
  @ApiOperation({ summary: "The part's DFM report from everything it has: the 2D path on its drawing's reading and the 3D path on its CAD analysis, each finding labelled with its path, evidence and confidence; checks a missing input cannot answer are \"unavailable\" or \"not evaluated\", never passed." })
  async partReport(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string): Promise<DfmReport> {
    return (await this.dfm.partReport(id, { userId: user.id, token })).report;
  }
}
