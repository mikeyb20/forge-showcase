import { useCallback, useLayoutEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View, type TextStyle } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import {
  eventsApi,
  remindersApi,
  parseRRuleParts,
  formatDayLabel,
  type EventRecord,
  type RRuleParts,
} from '@forge/sdk';
import { recurrenceSummary } from '../state/recurrenceSummary.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Card } from '../components/ui/Card.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import type { EventDetailScreenProps } from '../navigation/types.ts';


// 'YYYY-MM-DDTHH:MM:SS' -> 'HH:MM'
function wallTime(local: string): string {
  return local.slice(11, 16);
}

// Human "When" line from the event's wall-clock local times (in its own timezone).
function whenText(ev: EventRecord): string {
  const day = formatDayLabel(ev.startLocal.slice(0, 10));
  if (ev.allDay) return `${day} · All day`;
  return `${day} · ${wallTime(ev.startLocal)} – ${wallTime(ev.endLocal)}`;
}

function offsetLabel(minutes: number): string {
  if (minutes === 0) return 'At time';
  if (minutes % 10080 === 0) return `${minutes / 10080} week before`;
  if (minutes % 1440 === 0) return `${minutes / 1440} day before`;
  if (minutes % 60 === 0) return `${minutes / 60} hour before`;
  return `${minutes} min before`;
}

export function EventDetailScreen({ route, navigation }: EventDetailScreenProps) {
  const { eventId } = route.params;
  const styles = useStyles();
  const [event, setEvent] = useState<EventRecord | null>(null);
  const [offsets, setOffsets] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    let active = true;
    Promise.all([eventsApi.get(eventId), remindersApi.get(eventId)])
      .then(([ev, rem]) => {
        if (!active) return;
        setEvent(ev);
        setOffsets(rem.offsets);
        setError('');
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

  useFocusEffect(load);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () =>
        event ? (
          <Pressable onPress={() => navigation.navigate('EventEdit', { eventId })} hitSlop={12}>
            <Text style={styles.editTxt}>Edit</Text>
          </Pressable>
        ) : null,
    });
  }, [navigation, event, eventId, styles.editTxt]);

  function confirmDelete() {
    Alert.alert('Delete event', 'This deletes the entire series. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await eventsApi.remove(eventId);
            navigation.goBack();
          } catch (e) {
            Alert.alert('Failed to delete', e instanceof Error ? e.message : 'Unknown error');
          }
        },
      },
    ]);
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Loading…</Text>
      </View>
    );
  }
  if (error || !event) {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{error || 'Event not found'}</Text>
      </View>
    );
  }

  const repeat = parseRRuleParts(event.rrule);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Card>
        <Text style={styles.title}>{event.title}</Text>
        {event.description ? <Text style={styles.desc}>{event.description}</Text> : null}
      </Card>

      <View style={styles.gap} />
      <Card>
        <Row label="When" value={whenText(event)} styles={styles} />
        <Row label="Timezone" value={event.timezone} styles={styles} />
        <Row label="Repeats" value={recurrenceSummary(repeat)} styles={styles} />
      </Card>

      {offsets.length > 0 && (
        <>
          <View style={styles.gap} />
          <Card>
            <Text style={styles.rowLabel}>Reminders</Text>
            <View style={styles.chips}>
              {offsets.map((m) => (
                <View key={m} style={styles.chipWrap}>
                  <Badge tone="accent" label={offsetLabel(m)} />
                </View>
              ))}
            </View>
          </Card>
        </>
      )}

      <View style={styles.gap} />
      <Pressable onPress={confirmDelete} style={styles.deleteBtn}>
        <Text style={styles.deleteTxt}>Delete event</Text>
      </Pressable>
      <Text style={styles.note}>Editing or deleting affects the whole series.</Text>
    </ScrollView>
  );
}

function Row({
  label,
  value,
  styles,
}: {
  label: string;
  value: string;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceLg, paddingBottom: 40 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
  },
  muted: { color: t.textMuted, fontSize: t.fontSizeMd },
  error: { color: t.error, fontSize: t.fontSizeMd },
  gap: { height: 12 },
  title: {
    color: t.textPrimary,
    fontSize: t.fontSizeXl,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
  desc: { color: t.textSecondary, fontSize: t.fontSizeMd, marginTop: 8 },
  row: { marginBottom: 12 },
  rowLabel: {
    color: t.textMuted,
    fontSize: t.fontSizeSm,
    marginBottom: 2,
  },
  rowValue: { color: t.textPrimary, fontSize: t.fontSizeMd },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm, marginTop: 8 },
  chipWrap: {},
  deleteBtn: { alignItems: 'center', paddingVertical: 14 },
  deleteTxt: {
    color: t.error,
    fontSize: t.fontSizeMd,
    fontWeight: t.fontWeightMedium as TextStyle['fontWeight'],
  },
  note: { color: t.textMuted, fontSize: t.fontSizeXs, textAlign: 'center', marginTop: 4 },
  editTxt: {
    color: t.accent,
    fontSize: t.fontSizeMd,
    fontWeight: t.fontWeightMedium as TextStyle['fontWeight'],
  },
}));
