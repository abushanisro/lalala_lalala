import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { IntakeChatDto, IntakeChatLabelDto } from './dto/intake-chat.dto';
import { IntakeChatsService, type IntakeChat, type IntakeChatSummary } from './intake-chats.service';
import { OrgRole } from '../../common/authz/authz-policy';
import { AccessToken } from '../../common/decorators/access-token.decorator';
import { CurrentOrganization } from '../../common/decorators/current-organization.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { OrganizationContextGuard } from '../../common/guards/organization-context.guard';

/**
 * The New page's chats, kept with the person who wrote them, so signing out or another browser does not lose them. Each person
 * reads and changes their own chats only, in the organization they were written in. Conversation text only: files by name, no cost.
 */
@ApiTags('Intake chats')
@ApiBearerAuth()
@OrgRole('viewer')
@UseGuards(OrganizationContextGuard)
@Controller({ path: 'intake-chats', version: '1' })
export class IntakeChatsController {
  constructor(private readonly chats: IntakeChatsService) {}

  @Get()
  @ApiOperation({ summary: "The caller's own chats of the New page, the pinned first, then the newest (at most 200)." })
  list(@CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string): Promise<IntakeChatSummary[]> {
    return this.chats.list({ userId: user.id, organizationId, token });
  }

  @Get(':id')
  @ApiOperation({ summary: "One of the caller's chats, with its conversation." })
  @ApiResponse({ status: 404, description: 'intake_chat_not_found' })
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string): Promise<IntakeChat> {
    return this.chats.get(id, { userId: user.id, organizationId, token });
  }

  @Put(':id')
  @ApiOperation({ summary: 'Keep a chat as it now is (written when new, else changed).' })
  keep(
    @Param('id', ParseUUIDPipe) id: string, @Body() dto: IntakeChatDto, @CurrentUser() user: { id: string }, @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<IntakeChatSummary> {
    return this.chats.keep(id, dto, { userId: user.id, organizationId, token });
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change how a chat is listed: its title, whether it is pinned, the page of what it made.' })
  @ApiResponse({ status: 404, description: 'intake_chat_not_found' })
  label(
    @Param('id', ParseUUIDPipe) id: string, @Body() dto: IntakeChatLabelDto, @CurrentUser() user: { id: string }, @AccessToken() token: string,
    @CurrentOrganization() organizationId: string,
  ): Promise<IntakeChatSummary> {
    return this.chats.label(id, dto, { userId: user.id, organizationId, token });
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a chat.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: { id: string }, @AccessToken() token: string, @CurrentOrganization() organizationId: string): Promise<void> {
    await this.chats.remove(id, { userId: user.id, organizationId, token });
  }
}
