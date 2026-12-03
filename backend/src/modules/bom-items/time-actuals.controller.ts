import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { RecordTimeActualDto } from './dto/time-actuals.dto';
import { TimeActualsService } from './services/time-actuals.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

interface User { id: string }

/**
 * Measured cycle times of a part's operations beside their estimates. Anyone who can see the part reads them; a member records one
 * against an applied cost line of the part and removes one. The estimate a measurement is compared with is the server's own.
 */
@ApiTags('BOM Items')
@ApiBearerAuth()
@OrgRole('member')
@Controller({ path: 'bom-items', version: '1' })
export class TimeActualsController {
  constructor(private readonly actuals: TimeActualsService) {}

  @OrgRole('viewer')
  @Get(':id/time-actuals')
  @ApiOperation({ summary: "The part's applied cost lines with their latest measured cycle time, every measurement of the part, and how close its estimates were" })
  async list(@Param('id', ParseUUIDPipe) id: string, @AccessToken() token: string) {
    return this.actuals.forItem(id, token);
  }

  @Post(':id/time-actuals')
  @ApiOperation({ summary: "Record one measured cycle time against an applied cost line of the part; the estimate it is compared with is that line's, read by the server" })
  async record(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RecordTimeActualDto, @CurrentUser() user: User, @AccessToken() token: string) {
    return this.actuals.record(id, dto, user.id, token);
  }

  @Delete(':id/time-actuals/:actualId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove one measured cycle time of the part' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Param('actualId', ParseUUIDPipe) actualId: string, @AccessToken() token: string): Promise<void> {
    await this.actuals.remove(id, actualId, token);
  }
}

/** How close estimated cycle times are to measured ones, over every measurement the caller's organizations hold. */
@ApiTags('BOM Items')
@ApiBearerAuth()
@OrgRole('viewer')
@Controller({ path: 'time-actuals', version: '1' })
export class TimeAccuracyController {
  constructor(private readonly actuals: TimeActualsService) {}

  @Get('accuracy')
  @ApiOperation({ summary: 'Estimated against measured cycle times: in all, by machine class and by operation, with how many measurements and parts each figure rests on' })
  async study(@AccessToken() token: string, @Query('location') location?: string) {
    return this.actuals.study(token, location);
  }
}
