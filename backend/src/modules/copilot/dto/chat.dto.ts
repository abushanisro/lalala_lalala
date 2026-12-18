import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export const COPILOT_MAX_MESSAGES = 8;
export const COPILOT_MAX_USER_CHARS = 2000;
export const COPILOT_MAX_ASSISTANT_CHARS = 8000;
export const COPILOT_MAX_TURNS = 10_000;
export const COPILOT_MODES = ['ask', 'deep_dive', 'plan'] as const;
export type CopilotMode = (typeof COPILOT_MODES)[number];

export class ConfirmMemoryProposalDto {
  @IsUUID()
  conversationId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COPILOT_MAX_TURNS)
  turn: number;
}

export class DeleteMemoryItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  preference: string;
}

export class CopilotMessageDto {
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsString()
  @MinLength(1)
  @MaxLength(COPILOT_MAX_ASSISTANT_CHARS)
  content: string;
}

export class CopilotChatDto {
  @IsUUID()
  bomItemId: string;

  @IsUUID()
  conversationId: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(COPILOT_MAX_TURNS)
  turn: number;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  location: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  batchSize?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(50)
  productionLifeYears?: number;

  @IsOptional()
  @IsIn(COPILOT_MODES)
  mode?: CopilotMode;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(COPILOT_MAX_MESSAGES)
  @ValidateNested({ each: true })
  @Type(() => CopilotMessageDto)
  messages: CopilotMessageDto[];
}
