import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

/** The BOM a chat of the New page has made: the chat's AI calls belong to it, and to its project. */
export class AiUsageChatDto {
  @ApiProperty({ format: 'uuid', description: 'The BOM the chat made.' })
  @IsUUID()
  bomId!: string;
}
