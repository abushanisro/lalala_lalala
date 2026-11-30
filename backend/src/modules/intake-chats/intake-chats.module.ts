import { Module } from '@nestjs/common';

import { IntakeChatsController } from './intake-chats.controller';
import { IntakeChatsService } from './intake-chats.service';
import { DatabaseModule } from '../../common/database/database.module';

/** The New page's chats, kept with the person who wrote them (migration 1174). */
@Module({
  imports: [DatabaseModule],
  controllers: [IntakeChatsController],
  providers: [IntakeChatsService],
})
export class IntakeChatsModule {}
