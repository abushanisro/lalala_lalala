import { Injectable, NotFoundException } from '@nestjs/common';

import { DatabaseService } from '../../common/database/database.service';

import type { IntakeChatDto, IntakeChatLabelDto } from './dto/intake-chat.dto';

export interface IntakeChatSummary {
  id: string;
  title: string;
  named: boolean;
  pinned: boolean;
  made: string | null;
  updatedAt: string;
}
export interface IntakeChat extends IntakeChatSummary {
  chat: Record<string, unknown>;
}

interface Row {
  id: string;
  title: string;
  named: boolean;
  pinned: boolean;
  made: string | null;
  updated_at: string;
  chat?: Record<string, unknown>;
}
interface Caller {
  userId: string;
  organizationId: string;
  token: string;
}

const LISTED = 'id, title, named, pinned, made, updated_at';
const LISTED_AT_MOST = 200;

const summary = (r: Row): IntakeChatSummary => ({
  id: r.id,
  title: r.title,
  named: r.named,
  pinned: r.pinned,
  made: r.made,
  updatedAt: r.updated_at,
});

@Injectable()
export class IntakeChatsService {
  constructor(private readonly database: DatabaseService) {}

  private as(token: string) {
    return this.database.getUserClient(token).from('intake_chats');
  }

  async list(caller: Caller): Promise<IntakeChatSummary[]> {
    const { data, error } = await this.as(caller.token)
      .select(LISTED)
      .eq('organization_id', caller.organizationId)
      .order('pinned', { ascending: false })
      .order('updated_at', { ascending: false })
      .limit(LISTED_AT_MOST);
    if (error) throw new Error(`Could not read the chats: ${error.message}`);
    return ((data ?? []) as Row[]).map(summary);
  }

  async get(id: string, caller: Caller): Promise<IntakeChat> {
    const { data, error } = await this.as(caller.token)
      .select(`${LISTED}, chat`)
      .eq('id', id)
      .eq('organization_id', caller.organizationId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the chat: ${error.message}`);
    if (!data)
      throw new NotFoundException({
        code: 'intake_chat_not_found',
        message: 'There is no such chat.',
      });
    const row = data as Row;
    return { ...summary(row), chat: row.chat ?? {} };
  }

  async keep(id: string, dto: IntakeChatDto, caller: Caller): Promise<IntakeChatSummary> {
    const change = {
      title: dto.title,
      chat: dto.chat,
      updated_at: new Date().toISOString(),
      ...(dto.named !== undefined ? { named: dto.named } : {}),
      ...(dto.pinned !== undefined ? { pinned: dto.pinned } : {}),
      ...(dto.made !== undefined ? { made: dto.made } : {}),
    };
    const changed = await this.as(caller.token)
      .update(change)
      .eq('id', id)
      .eq('organization_id', caller.organizationId)
      .select(LISTED);
    if (changed.error)
      throw new Error(`Could not keep the chat: ${changed.error.message}`);
    const rows = (changed.data ?? []) as Row[];
    if (rows[0]) return summary(rows[0]);
    const written = await this.as(caller.token)
      .insert({
        id,
        user_id: caller.userId,
        organization_id: caller.organizationId,
        ...change,
      })
      .select(LISTED)
      .single();
    if (written.error || !written.data)
      throw new Error(`Could not keep the chat: ${written.error?.message ?? 'no row'}`);
    return summary(written.data as Row);
  }

  async label(
    id: string,
    dto: IntakeChatLabelDto,
    caller: Caller,
  ): Promise<IntakeChatSummary> {
    const change = {
      ...(dto.title !== undefined ? { title: dto.title } : {}),
      ...(dto.named !== undefined ? { named: dto.named } : {}),
      ...(dto.pinned !== undefined ? { pinned: dto.pinned } : {}),
      ...(dto.made !== undefined ? { made: dto.made } : {}),
    };
    const { data, error } = await this.as(caller.token)
      .update(change)
      .eq('id', id)
      .eq('organization_id', caller.organizationId)
      .select(LISTED);
    if (error) throw new Error(`Could not change the chat: ${error.message}`);
    const row = ((data ?? []) as Row[])[0];
    if (!row)
      throw new NotFoundException({
        code: 'intake_chat_not_found',
        message: 'There is no such chat.',
      });
    return summary(row);
  }

  async remove(id: string, caller: Caller): Promise<void> {
    const { error } = await this.as(caller.token)
      .delete()
      .eq('id', id)
      .eq('organization_id', caller.organizationId);
    if (error) throw new Error(`Could not remove the chat: ${error.message}`);
  }
}
