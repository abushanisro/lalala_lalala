import { Controller, Get, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { DfmService } from './dfm.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

import type { DfmReport } from './dfm-report';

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
