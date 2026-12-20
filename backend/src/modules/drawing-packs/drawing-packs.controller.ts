import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { DrawingPacksService } from './drawing-packs.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

import type { Response } from 'express';

@ApiTags('Drawing packs')
@ApiBearerAuth()
@OrgRole('viewer')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'drawing-packs', version: '1' })
export class DrawingPacksController {
  constructor(private readonly packs: DrawingPacksService) {}

  @Get('items/:itemId/row')
  @ApiOperation({
    summary:
      "A sheet metal part of a drawing pack as one row of the should-cost report: its blank, nest, cutting, weights, each operation's machine, labour, setup and other cost, the part cost and its ex-works price at the factory's quote rates.",
  })
  row(
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Query('location') location: string | undefined,
    @CurrentUser() user: { id: string },
    @CurrentOrganization() organizationId: string,
    @AccessToken() token: string,
  ) {
    const at = (location ?? '').trim();
    return this.packs.row(itemId, user.id, organizationId, token, at || undefined);
  }

  @Get('items/:itemId/dxf')
  @ApiOperation({ summary: "Download a part's flat pattern DXF, read from its drawing." })
  async dxf(
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser() user: { id: string },
    @AccessToken() token: string,
    @Res() res: Response,
  ): Promise<void> {
    const { buffer, filename } = await this.packs.dxf(itemId, user.id, token);
    res.setHeader('Content-Type', 'application/dxf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(filename)}"`,
    );
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  }

  @Get(':bomId/ai-spend')
  @ApiOperation({
    summary:
      "What a drawing pack's BOM has cost in AI, for each step, run kind (test or production) and model.",
  })
  aiSpend(
    @Param('bomId', ParseUUIDPipe) bomId: string,
    @CurrentOrganization() organizationId: string,
    @AccessToken() token: string,
  ) {
    return this.packs.aiSteps(bomId, organizationId, token);
  }
}
