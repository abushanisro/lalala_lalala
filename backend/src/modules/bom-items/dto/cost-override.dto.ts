import { IsNumber, IsOptional, IsString, Min } from 'class-validator';

export class CostOverrideDto {
  @IsString()
  fieldKey!: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  value?: number | null;

  @IsOptional()
  @IsString()
  location?: string;
}
