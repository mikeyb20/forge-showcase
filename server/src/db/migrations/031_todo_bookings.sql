-- 031: to-do bookings and tick history (fix list 33).
--
-- Book a to-do on a day from the Calendar page (scheduled_date + start/end, like
-- todos.py schedule; the row stays status 'open' and the API calls it 'scheduled'),
-- and take a tick back (done_history keeps each tick's time so undone can restore
-- the one before, like todos.py done_dates). Additive columns only: safe on the
-- live database.
ALTER TABLE todos ADD COLUMN IF NOT EXISTS done_history TIMESTAMPTZ[] NOT NULL DEFAULT '{}';
ALTER TABLE todos ADD COLUMN IF NOT EXISTS scheduled_date DATE;
ALTER TABLE todos ADD COLUMN IF NOT EXISTS start_time VARCHAR(5);
ALTER TABLE todos ADD COLUMN IF NOT EXISTS end_time VARCHAR(5);
