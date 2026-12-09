-- 1244: a material cost record remembers the price the cost engine set it at
--
-- Apply writes a part's material record at the cost engine's price per kg, so the applied material cost is the quoted one. When
-- that price later changed (a new price list, an index-linked price for the location), Apply kept the record: it was only written
-- again when the usage or the Digital Factory changed. The applied table then showed the old material cost beside a quote at the
-- new one, for good: a titanium part stayed at the price of the day it was first applied, less than half of what was quoted.
--
-- Apply could not simply overwrite a record whose price differs from the engine's, because that is also what a price a person
-- typed, or a catalog price the engine did not use, looks like. The record now says which it is: engine_unit_cost_usd is the
-- engine's price per kg (USD) the record's unit cost was set to. While the unit cost still equals it, the record is the engine's,
-- and Apply writes it again when the engine's price has moved (material-cost-snapshot.service.ts). A unit cost changed since is a
-- person's own and stays. NULL: the unit cost was never the engine's (or the record is from before this column and its note does
-- not say so).
--
-- Records written before carry the engine's price in their note ("... the cost engine's price per kg (14.0799 USD) ..."): where
-- the unit cost still equals that figure, the column is filled from it, so the next Apply of such a part is at today's price.
--
-- Idempotent.

ALTER TABLE raw_material_cost_records ADD COLUMN IF NOT EXISTS engine_unit_cost_usd numeric;

COMMENT ON COLUMN raw_material_cost_records.engine_unit_cost_usd IS
  'The cost engine''s price per kg (USD) this record''s unit cost was set to by an Apply. While unit_cost equals it the record is the engine''s and is written again when the engine''s price moves; NULL when the unit cost is a catalog price the engine did not use or a person''s own (migration 1244).';

UPDATE raw_material_cost_records r
   SET engine_unit_cost_usd = r.unit_cost
 WHERE r.engine_unit_cost_usd IS NULL
   AND r.notes ~ 'cost engine''s price per kg \([0-9]+(\.[0-9]+)? USD\)'
   AND round(r.unit_cost::numeric, 4) = substring(r.notes from 'cost engine''s price per kg \(([0-9]+(?:\.[0-9]+)?) USD\)')::numeric;

NOTIFY pgrst, 'reload schema';
