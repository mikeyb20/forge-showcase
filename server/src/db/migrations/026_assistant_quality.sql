-- 026: routing and answer quality on assistant_usage (docs/assistant.md "Routing").
--
-- skill_group: the skill group the request was routed to (or, with routing off, the group of
--   the skill the model picked); '' when unknown. The usage page's "By task group" table and
--   the summary's by_group come from it, so the owner can see which model size each kind of
--   task needs.
-- request_id: the random id every assistant reply carries; POST /assistant/feedback finds the
--   caller's own row by it. NULL on rolled-up rows.
-- rating: the user's thumbs on the reply: 1 good, -1 bad, NULL not rated. The NF-15 roll-up
--   groups by rating too, so the good/bad counts survive it.
ALTER TABLE assistant_usage ADD COLUMN IF NOT EXISTS skill_group VARCHAR(32) NOT NULL DEFAULT '';
ALTER TABLE assistant_usage ADD COLUMN IF NOT EXISTS request_id VARCHAR(40);
ALTER TABLE assistant_usage ADD COLUMN IF NOT EXISTS rating SMALLINT NULL CHECK (rating IN (-1, 1));

CREATE UNIQUE INDEX IF NOT EXISTS idx_assistant_usage_request
    ON assistant_usage (request_id) WHERE request_id IS NOT NULL;
