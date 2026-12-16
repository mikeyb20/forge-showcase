// Event reminders (chunk 69). Offsets are minutes-before the (next) occurrence start, ascending.
// The wire payload is a flat { offsets: number[] } — no snake/camel mapping needed.
export interface EventRemindersResponse {
  offsets: number[];
}

export interface SetRemindersRequest {
  offsets: number[];
}
