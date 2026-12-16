import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import {
  AUTOMATION_IMPORT_STATUS_KEY,
  adminConfigApi,
  formatLastChecked,
  formatReportDate,
  notesApi,
  parseAutomationImportStatus,
  todaysReport,
  type Note,
} from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';
import { navigationRef } from '../navigation/navigationRef.ts';
import { makeStyles } from '../theme/makeStyles.ts';

/**
 * "Today's brief" card on Home (AC-58): opens the latest brief when there is
 * one for today, else says when the last check ran (admins; D-32). Hidden for
 * users who have no reports at all.
 */
export function TodaysBriefCard() {
  const styles = useStyles();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [latest, setLatest] = useState<Note[] | null>(null);
  const [lastChecked, setLastChecked] = useState('');

  useFocusEffect(
    useCallback(() => {
      let active = true;
      notesApi
        .list({ kind: 'report', limit: 1 })
        .then((d) => {
          if (active) setLatest(d.notes);
        })
        .catch(() => undefined);
      if (isAdmin) {
        adminConfigApi
          .get()
          .then(({ config }) => {
            const s = parseAutomationImportStatus(config[AUTOMATION_IMPORT_STATUS_KEY]);
            if (active) setLastChecked(formatLastChecked(s?.lastRunAt));
          })
          .catch(() => undefined);
      }
      return () => {
        active = false;
      };
    }, [isAdmin]),
  );

  if (latest === null || (latest.length === 0 && !isAdmin)) return null;

  const today = todaysReport(latest);
  const open = (id: number) => {
    if (!navigationRef.isReady()) return;
    navigationRef.navigate('Tabs', {
      screen: 'Notes',
      params: { screen: 'NoteDetail', params: { noteId: id } },
    });
  };

  if (today) {
    return (
      <Pressable
        onPress={() => open(today.id)}
        style={styles.card}
        accessibilityRole="button"
        accessibilityLabel={`Today's brief: ${today.title}`}
      >
        <View style={styles.textWrap}>
          <Text style={styles.label}>Today's brief</Text>
          <Text style={styles.hint} numberOfLines={1}>
            {today.title}
          </Text>
        </View>
        <Text style={styles.action}>Read ›</Text>
      </Pressable>
    );
  }

  const older = latest[0];
  return (
    <Pressable
      onPress={() => older && open(older.id)}
      disabled={!older}
      style={styles.card}
      accessibilityRole="button"
    >
      <View style={styles.textWrap}>
        <Text style={styles.label}>Today's brief</Text>
        <Text style={styles.hint} numberOfLines={2}>
          {['No brief yet today', lastChecked].filter(Boolean).join(' · ')}
          {older ? `\nLatest: ${formatReportDate(older.createdAt)}` : ''}
        </Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radLg,
    borderLeftWidth: 3,
    borderLeftColor: t.accent,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    marginBottom: t.spaceMd,
  },
  textWrap: { flex: 1 },
  label: { color: t.textPrimary, fontSize: 16, fontWeight: '600' },
  hint: { color: t.textMuted, fontSize: 13, marginTop: 2 },
  action: { color: t.accent, fontSize: 14, fontWeight: '600' },
}));
