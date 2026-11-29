import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

import { MAX_SELECTED } from '../part-features';
import { MAX_MESSAGE_CHARS, MAX_MESSAGES } from '../studio-turn';

export class StudioMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] }) @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty() @IsString() @MinLength(1) @MaxLength(MAX_MESSAGE_CHARS)
  content!: string;
}

/**
 * What the person has selected in the part's 3D model when they send the message: ids from GET /cost-studio-features, and the one
 * occurrence that is zoomed in on. The server reads what they are from the part's own analysis; nothing else of it is taken.
 */
export class StudioAboutDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_SELECTED) @IsString({ each: true }) @Matches(/^(f\d{1,3}|s:[a-z]{2,12})$/, { each: true })
  ids!: string[];

  @ApiPropertyOptional({ description: 'The occurrence zoomed in on, counted from 0; left out or null for all of them.', nullable: true })
  @IsOptional() @IsInt() @Min(0)
  occurrence?: number | null;
}

/** One turn of the chat beside a part: the part, and what was said so far, ending with the person's message. */
export class StudioTurnDto {
  @ApiProperty() @IsUUID()
  bomItemId!: string;

  @ApiProperty({ type: [StudioMessageDto], description: 'What was said, oldest first, ending with the person\'s message. Words only.' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_MESSAGES) @ValidateNested({ each: true }) @Type(() => StudioMessageDto)
  messages!: StudioMessageDto[];

  @ApiPropertyOptional({ type: StudioAboutDto, description: "What is selected in the part's 3D model: the message is about it." })
  @IsOptional() @ValidateNested() @Type(() => StudioAboutDto)
  about?: StudioAboutDto;
}
