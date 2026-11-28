import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';

import { MAX_MESSAGE_CHARS, MAX_MESSAGES } from '../studio-turn';

export class StudioMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] }) @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(MAX_MESSAGE_CHARS)
  content!: string;
}

/** One turn of the chat beside a part: the part, and what was said so far, ending with the person's message. */
export class StudioTurnDto {
  @ApiProperty() @IsUUID()
  bomItemId!: string;

  @ApiProperty({ type: [StudioMessageDto], description: 'What was said, oldest first, ending with the person\'s message. Words only.' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_MESSAGES) @ValidateNested({ each: true }) @Type(() => StudioMessageDto)
  messages!: StudioMessageDto[];
}
