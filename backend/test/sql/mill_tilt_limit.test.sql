-- 1265: each 5 axis mill of the machine reference states its tilt limit on its record, in every location.
-- mill_tilt_limit.setup.sql holds the machine records the cases need.
-- migrations: 1265_machining_mill_tilt_limit
DO $$
BEGIN
  -- The reference's own figure, by machine class and name, in every location the machine is on file.
  ASSERT (SELECT (specs->>'max_tilt_angle_deg')::numeric FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001201') = 120, 'the USA record tilts 120 degrees';
  ASSERT (SELECT (specs->>'max_tilt_angle_deg')::numeric FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001202') = 120, 'and so does its India record';
  ASSERT (SELECT (specs->>'max_tilt_angle_deg')::numeric FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001101') = 110, 'a 110 degree machine';
  -- A record with no specs yet gets them: a NULL is not left NULL.
  ASSERT (SELECT (specs->>'max_tilt_angle_deg')::numeric FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000000401') = 40, 'a 40 degree machine with no specs before';
  -- Nothing else of a record is changed.
  ASSERT (SELECT specs - 'max_tilt_angle_deg' FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001201') = '{"index_time_s": 1.1, "rapid_traverse_mm_per_min": 38100}'::jsonb, 'the other keys are kept';
  ASSERT (SELECT specs->>'rate_currency' FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001202') = 'INR', 'a location''s own key is kept';
  -- A mill the reference does not list states none: its setups are planned at 90 degrees, and its plan says so.
  ASSERT NOT (SELECT specs ? 'max_tilt_angle_deg' FROM mhr_records WHERE id = '00000000-0000-0000-0000-00000000aaaa'), 'a shop''s own mill is left as it is';
  -- The match is by class and name together: a machine of another class under the same name is not a 5 axis mill.
  ASSERT (SELECT specs FROM mhr_records WHERE id = '00000000-0000-0000-0000-00000000bbbb') = '{"index_time_s": 1.8}'::jsonb, 'another class is untouched';
  ASSERT (SELECT count(*) FROM mhr_records WHERE specs ? 'max_tilt_angle_deg') = 4, 'four records in all';
END $$;

-- Applied again, it sets the same values: nothing is added or lost.
\i /migrations/1265_machining_mill_tilt_limit.sql
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM mhr_records WHERE specs ? 'max_tilt_angle_deg') = 4, 'still four records';
  ASSERT (SELECT specs FROM mhr_records WHERE id = '00000000-0000-0000-0000-000000001201') = '{"index_time_s": 1.1, "rapid_traverse_mm_per_min": 38100, "max_tilt_angle_deg": 120}'::jsonb, 'the same record after a second run';
END $$;
