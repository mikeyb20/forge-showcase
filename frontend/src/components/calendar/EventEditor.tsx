import { useEffect, useState } from 'react';
import {
  eventsApi,
  remindersApi,
  buildRRule,
  parseRRuleParts,
  deviceTimeZone,
  type RRuleParts,
  type EventRecord,
} from '@forge/sdk';
import { Modal } from '../ui/Modal.tsx';
import { Input } from '../ui/Input.tsx';
import { Button } from '../ui/Button.tsx';
import { RepeatPicker } from './RepeatPicker.tsx';
import { ReminderPicker } from './ReminderPicker.tsx';

interface EventEditorProps {
  mode: 'create' | 'edit';
  eventId?: number;
  initialDateKey?: string; // 'YYYY-MM-DD' for create defaults
  onClose: () => void;
  onSaved: (event: EventRecord | null) => void; // null after a delete
}

interface FormState {
  title: string;
  description: string;
  startLocal: string; // 'YYYY-MM-DDTHH:MM'
  endLocal: string;
  timezone: string;
  allDay: boolean;
  repeat: RRuleParts;
  offsets: number[];
}

type Patch = (p: Partial<FormState>) => void;

const emptyRepeat = (): RRuleParts => ({
  freq: 'none',
  interval: 1,
  byDay: [],
  ends: 'never',
  until: null,
  count: null,
});

const dateOf = (local: string) => local.slice(0, 10);

function makeInitialForm(initialDateKey?: string): FormState {
  const day = initialDateKey ?? new Date().toISOString().slice(0, 10);
  return {
    title: '',
    description: '',
    startLocal: `${day}T09:00`,
    endLocal: `${day}T09:30`,
    timezone: deviceTimeZone(),
    allDay: false,
    repeat: emptyRepeat(),
    offsets: [],
  };
}

function formFromEvent(ev: EventRecord, offsets: number[]): FormState {
  return {
    title: ev.title,
    description: ev.description,
    startLocal: ev.startLocal.slice(0, 16),
    endLocal: ev.endLocal.slice(0, 16),
    timezone: ev.timezone,
    allDay: ev.allDay,
    repeat: parseRRuleParts(ev.rrule),
    offsets,
  };
}

function validate(form: FormState): string | null {
  if (!form.title.trim()) return 'Title is required.';
  if (form.endLocal < form.startLocal) return 'End must be on or after start.';
  return null;
}

// Create or update the event, then replace-set its reminders. Returns the saved record.
async function persist(
  mode: 'create' | 'edit',
  eventId: number | undefined,
  form: FormState,
): Promise<EventRecord> {
  const body = {
    title: form.title.trim(),
    description: form.description,
    startLocal: form.startLocal,
    endLocal: form.endLocal,
    timezone: form.timezone,
    allDay: form.allDay,
    rrule: buildRRule(form.repeat), // string | null — null clears on edit
  };
  const ev =
    mode === 'create'
      ? await eventsApi.create(body)
      : await eventsApi.update(eventId as number, body);
  await remindersApi.set(ev.id, { offsets: form.offsets }); // replace-set; [] clears
  return ev;
}

function ScheduleFields({ form, patch }: { form: FormState; patch: Patch }) {
  const toggleAllDay = (next: boolean) => {
    if (!next) return patch({ allDay: false });
    patch({
      allDay: true,
      startLocal: `${dateOf(form.startLocal)}T00:00`,
      endLocal: `${dateOf(form.endLocal)}T23:59`,
    });
  };
  const setStart = (v: string) =>
    patch(form.allDay ? { startLocal: `${v}T00:00` } : { startLocal: v });
  const setEnd = (v: string) => patch(form.allDay ? { endLocal: `${v}T23:59` } : { endLocal: v });

  return (
    <>
      <label className="flex items-center gap-2 text-sm text-text-primary">
        <input
          type="checkbox"
          checked={form.allDay}
          onChange={(e) => toggleAllDay(e.target.checked)}
        />
        All day
      </label>
      <div className="grid grid-cols-2 gap-3">
        <Input
          id="event-start"
          label="Start"
          type={form.allDay ? 'date' : 'datetime-local'}
          value={form.allDay ? dateOf(form.startLocal) : form.startLocal}
          onChange={(e) => setStart(e.target.value)}
        />
        <Input
          id="event-end"
          label="End"
          type={form.allDay ? 'date' : 'datetime-local'}
          value={form.allDay ? dateOf(form.endLocal) : form.endLocal}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <Input
        id="event-timezone"
        label="Timezone"
        value={form.timezone}
        onChange={(e) => patch({ timezone: e.target.value })}
        placeholder="America/New_York"
      />
    </>
  );
}

function EventFormFields({
  form,
  patch,
  error,
}: {
  form: FormState;
  patch: Patch;
  error: string | null;
}) {
  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="rounded-md border border-error/30 bg-error/10 px-3 py-2 text-sm text-error">
          {error}
        </div>
      )}

      <Input
        id="event-title"
        label="Title"
        value={form.title}
        onChange={(e) => patch({ title: e.target.value })}
        placeholder="Event title"
      />

      <div>
        <label
          htmlFor="event-description"
          className="block text-sm font-medium text-text-secondary mb-1"
        >
          Description
        </label>
        <textarea
          id="event-description"
          value={form.description}
          onChange={(e) => patch({ description: e.target.value })}
          rows={2}
          className="w-full bg-surface-tertiary border border-border-default rounded-md px-3 py-2
                     text-text-primary placeholder:text-text-muted focus:outline-none
                     focus:border-border-focus focus:ring-1 focus:ring-accent/50 transition-colors"
        />
      </div>

      <ScheduleFields form={form} patch={patch} />

      <RepeatPicker value={form.repeat} onChange={(repeat) => patch({ repeat })} />
      {form.repeat.freq !== 'none' && (
        <p className="text-xs text-text-muted">
          Editing a repeating event updates the whole series.
        </p>
      )}

      <ReminderPicker offsets={form.offsets} onChange={(offsets) => patch({ offsets })} />
    </div>
  );
}

function EditorFooter({
  mode,
  saving,
  onCancel,
  onSave,
  onDelete,
}: {
  mode: 'create' | 'edit';
  saving: boolean;
  onCancel: () => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      {mode === 'edit' && (
        <Button variant="danger" onClick={onDelete} disabled={saving} className="mr-auto">
          Delete
        </Button>
      )}
      <Button variant="ghost" onClick={onCancel} disabled={saving}>
        Cancel
      </Button>
      <Button onClick={onSave} loading={saving}>
        Save
      </Button>
    </>
  );
}

// Save/delete actions + their saving/error state. Kept out of the container to keep it small.
function useEventActions(
  mode: 'create' | 'edit',
  eventId: number | undefined,
  form: FormState,
  onSaved: (event: EventRecord | null) => void,
  onClose: () => void,
) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const message = validate(form);
    if (message) return setError(message);
    setSaving(true);
    setError(null);
    try {
      onSaved(await persist(mode, eventId, form));
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };
  const remove = async () => {
    if (eventId == null) return;
    setSaving(true);
    setError(null);
    try {
      await eventsApi.remove(eventId);
      onSaved(null);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };
  return { saving, error, setError, save, remove };
}

export function EventEditor({ mode, eventId, initialDateKey, onClose, onSaved }: EventEditorProps) {
  const [form, setForm] = useState<FormState>(() => makeInitialForm(initialDateKey));
  const [loading, setLoading] = useState(mode === 'edit');
  const patch: Patch = (p) => setForm((f) => ({ ...f, ...p }));
  const { saving, error, setError, save, remove } = useEventActions(
    mode,
    eventId,
    form,
    onSaved,
    onClose,
  );

  // Edit mode: load the event + reminders. setState lives only in the async callbacks (never
  // synchronously in the effect body), so a fresh mount per open keeps reset logic out of effects.
  useEffect(() => {
    if (mode !== 'edit' || eventId == null) return;
    let active = true;
    Promise.all([eventsApi.get(eventId), remindersApi.get(eventId)])
      .then(([ev, rem]) => active && setForm(formFromEvent(ev, rem.offsets)))
      .catch((e) => active && setError((e as Error).message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [mode, eventId, setError]);

  return (
    <Modal
      open
      onClose={onClose}
      title={mode === 'create' ? 'New event' : 'Edit event'}
      footer={
        <EditorFooter
          mode={mode}
          saving={saving}
          onCancel={onClose}
          onSave={save}
          onDelete={remove}
        />
      }
    >
      {loading ? (
        <p className="text-text-muted py-8 text-center">Loading…</p>
      ) : (
        <EventFormFields form={form} patch={patch} error={error} />
      )}
    </Modal>
  );
}
