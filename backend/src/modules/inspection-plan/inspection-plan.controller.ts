import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { InspectionPlanService } from './inspection-plan.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';

/** The measuring instrument for every tolerance of a part: read by anyone who can see the part; nothing is written. */
@ApiTags('BOM Items')
@ApiBearerAuth()
@OrgRole('viewer')
@Controller({ path: 'bom-items', version: '1' })
export class InspectionPlanController {
  constructor(private readonly plans: InspectionPlanService) {}

  @Get(':id/inspection-plan')
  @ApiOperation({ summary: "For every tolerance of the part's features, the measuring instrument that checks it, chosen from the instrument catalogue by the 10 to 1 rule, with the reason and the source" })
  async plan(@Param('id', ParseUUIDPipe) id: string, @AccessToken() token: string) {
    return this.plans.plan(id, token);
  }
}
