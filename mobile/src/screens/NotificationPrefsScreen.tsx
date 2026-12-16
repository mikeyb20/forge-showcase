import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { notificationsApi, type NotificationPreference } from '@forge/sdk';
import { formatEventTypeLabel } from '../state/notificationLabels.ts';
import type { NotificationPrefsScreenProps } from '../navigation/types.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { padForClip } from '../state/textPad.ts';
import { EmptyState } from '../components/ui/EmptyState.tsx';

export function NotificationPrefsScreen(_props: NotificationPrefsScreenProps) {
  const t = useTheme();
  const styles = useStyles();

  const [prefs, setPrefs] = useState<NotificationPreference[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await notificationsApi.getPreferences();
      setPrefs(res.preferences);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load preferences');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = useCallback(
    async (eventType: string, enabled: boolean) => {
      const prev = prefs;
      const next = prefs.map((p) => (p.event_type === eventType ? { ...p, enabled } : p));
      setPrefs(next); // optimistic
      try {
        await notificationsApi.updatePreferences(next);
      } catch {
        setPrefs(prev); // revert
        Alert.alert('Could not save', 'Your preference change was not saved. Please try again.');
      }
    },
    [prefs],
  );

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorTxt}>{error}</Text>
      </View>
    );
  }

  return (
    <FlatList
      style={styles.container}
      data={prefs}
      keyExtractor={(p) => p.event_type}
      ItemSeparatorComponent={() => <View style={styles.sep} />}
      ListHeaderComponent={
        <Text style={styles.header}>Choose which notifications you receive.</Text>
      }
      ListEmptyComponent={
        <EmptyState
          title="No notification settings"
          description="Settings appear once the server defines notification types."
        />
      }
      renderItem={({ item }) => (
        <View style={styles.row}>
          <Text style={styles.rowLabel}>{formatEventTypeLabel(item.event_type)}</Text>
          <Switch
            value={item.enabled}
            onValueChange={(v) => toggle(item.event_type, v)}
            trackColor={{ true: t.accent, false: t.surfaceTertiary }}
            thumbColor="#fff"
          />
        </View>
      )}
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
    padding: t.space2xl,
  },
  errorTxt: { color: t.error, fontSize: 14, textAlign: 'center' },
  emptyTxt: { color: t.textMuted, fontSize: 15 },
  header: {
    color: t.textMuted,
    fontSize: 13,
    paddingHorizontal: t.spaceLg,
    paddingTop: t.spaceLg,
    paddingBottom: t.spaceSm,
  },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary, marginLeft: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
  },
  rowLabel: { color: t.textPrimary, fontSize: 16, flex: 1, marginRight: 12 },
}));
