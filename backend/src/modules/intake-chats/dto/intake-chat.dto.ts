import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class IntakeChatLabelDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  named?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    description:
      "The page of what the chat made: a part's Manufacturing Intelligence page, else its BOM.",
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  made?: string;
}

export class IntakeChatDto extends IntakeChatLabelDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  declare title: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      'The conversation as the New page keeps it: no file contents and no cost.',
  })
  @IsObject()
  chat!: Record<string, unknown>;
}
