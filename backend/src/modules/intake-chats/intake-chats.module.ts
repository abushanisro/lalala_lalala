import { Module } from '@nestjs/common';

import { IntakeChatsController } from './intake-chats.controller';
import { IntakeChatsService } from './intake-chats.service';
import { DatabaseModule } from '../../common/database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [IntakeChatsController],
  providers: [IntakeChatsService],
})
export class IntakeChatsModule {}
