import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsUUID } from 'class-validator';

/** Most BOM items one bulk-totals request may name. A BOM page asks for its visible items, far below this. */
export const BULK_BOM_ITEM_IDS_MAX = 500;

/** Body of a bulk "totals for these BOM items" request. */
export class BulkBomItemIdsDto {
  @ApiPropertyOptional({ type: [String], maxItems: BULK_BOM_ITEM_IDS_MAX })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BULK_BOM_ITEM_IDS_MAX)
  @IsUUID('all', { each: true })
  bomItemIds?: string[];
}
