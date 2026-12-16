import { useEffect, useLayoutEffect, useState } from 'react';
import { Switch, Text, View, type TextStyle } from 'react-native';
import { eventsApi, remindersApi, parseRRuleParts, deviceTimeZone } from '@forge/sdk';
import { Button } from '../components/ui/Button.tsx';
import { Input } from '../components/ui/Input.tsx';
import { RepeatControl } from '../components/calendar/RepeatControl.tsx';
import { ReminderControl } from '../components/calendar/ReminderControl.tsx';
import { emptyEventForm, validateEventForm, type EventFormState } from '../state/eventForm.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { EventEditScreenProps } from '../navigation/types.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';

function todayKey(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function EventEditScreen({ route, navigation }: EventEditScreenProps) {
  const eventId = route.params?.eventId;
  const dateKey = route.params?.dateKey;
  const styles = useStyles();
  const t = useTheme();

  const [form, setForm] = useState<EventFormState>(() =>
    emptyEventForm(dateKey ?? todayKey(), deviceTimeZone()),
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!eventId);
  const [saving, setSaving] = useState(false);

  const patch = (p: Partial<EventFormState>) => setForm((prev) => ({ ...prev, ...p }));

  useEffect(() => {
    if (!eventId) return;
    let active = true;
    Promise.all([eventsApi.get(eventId), remindersApi.get(eventId)])
      .then(([ev, rem]) => {
        if (!active) return;
        setForm({
          title: ev.title,
          date: ev.startLocal.slice(0, 10),
          startTime: ev.startLocal.slice(11, 16),
          endTime: ev.endLocal.slice(11, 16),
          timezone: ev.timezone,
          allDay: ev.allDay,
          repeat: parseRRuleParts(ev.rrule),
          offsets: rem.offsets,
        });
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : 'Failed to load event');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [eventId]);

  useLayoutEffect(() => {
    navigation.setOptions({ title: eventId ? 'Edit Event' : 'New Event' });
  }, [navigation, eventId]);

  async function save() {
    const res = validateEventForm(form);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const ev = eventId
        ? await eventsApi.update(eventId, res.body)
        : await eventsApi.create(res.body);
      await remindersApi.set(ev.id, { offsets: res.offsets });
      navigation.goBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save event');
      setSaving(false);
    }
  }

  return (
    <KeyboardScroll style={styles.container} contentContainerStyle={styles.content}>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Input
        label="Title"
        value={form.title}
        onChangeText={(v) => patch({ title: v })}
        placeholder="Event title"
      />
      <View style={styles.gap} />

      <Input
        label="Date (YYYY-MM-DD)"
        value={form.date}
        onChangeText={(v) => patch({ date: v })}
        placeholder="2026-06-15"
      />
      <View style={styles.gap} />

      <View style={styles.switchRow}>
        <Text style={styles.switchLabel}>All day</Text>
        <Switch
          value={form.allDay}
          onValueChange={(v) => patch({ allDay: v })}
          trackColor={{ true: t.accent, false: t.surfaceTertiary }}
        />
      </View>
      <View style={styles.gap} />

      {!form.allDay && (
        <>
          <View style={styles.timeRow}>
            <View style={styles.timeInput}>
              <Input
                label="Start (HH:MM)"
                value={form.startTime}
                onChangeText={(v) => patch({ startTime: v })}
                placeholder="09:00"
              />
            </View>
            <View style={styles.timeInput}>
              <Input
                label="End (HH:MM)"
                value={form.endTime}
                onChangeText={(v) => patch({ endTime: v })}
                placeholder="09:30"
              />
            </View>
          </View>
          <View style={styles.gap} />
        </>
      )}

      <Input
        label="Timezone"
        value={form.timezone}
        onChangeText={(v) => patch({ timezone: v })}
        placeholder="UTC"
        autoCapitalize="none"
      />
      <View style={styles.gap} />

      <RepeatControl value={form.repeat} onChange={(repeat) => patch({ repeat })} />
      <View style={styles.gap} />

      <ReminderControl offsets={form.offsets} onChange={(offsets) => patch({ offsets })} />
      <View style={styles.gap} />

      <Button
        label={saving ? 'Saving…' : 'Save'}
        onPress={save}
        loading={saving}
        disabled={loading || !form.title.trim()}
        fullWidth
      />
    </KeyboardScroll>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceLg, paddingBottom: 48 },
  gap: { height: 16 },
  error: { color: t.error, fontSize: t.fontSizeSm, marginBottom: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  switchLabel: {
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    fontWeight: t.fontWeightMedium as TextStyle['fontWeight'],
  },
  timeRow: { flexDirection: 'row', gap: 12 },
  timeInput: { flex: 1 },
}));
