-- 029: one assistant_usage row per model call (fix-list item 19).
--
-- With routing on, a turn makes two model calls: the router (which group) and the pick
-- (which skill). Each now gets its own row with its own provider, model, tokens and cost,
-- so the router's model is no longer booked under the pick's model.
--
-- stage: 'router' or 'pick'. Rows written before this migration are 'pick' (they held the
--   whole turn). Request counts, failures and thumbs read 'pick' rows only; token and cost
--   sums read every row.
-- The request_id index becomes unique per (request_id, stage), since a routed turn's two
--   rows share its request id.
ALTER TABLE assistant_usage ADD COLUMN IF NOT EXISTS stage VARCHAR(8) NOT NULL DEFAULT 'pick';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'assistant_usage_stage_check') THEN
        ALTER TABLE assistant_usage ADD CONSTRAINT assistant_usage_stage_check
            CHECK (stage IN ('router', 'pick'));
    END IF;
END $$;

DROP INDEX IF EXISTS idx_assistant_usage_request;
CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_usage_request_stage
    ON assistant_usage (request_id, stage) WHERE request_id IS NOT NULL;
