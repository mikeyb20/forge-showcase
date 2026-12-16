import { useCallback, useLayoutEffect, useState } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View, type TextStyle } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import {
  eventsApi,
  groupInstancesByDay,
  localTimeLabel,
  type EventInstance,
} from '@forge/sdk';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { Button } from '../components/ui/Button.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { CalendarAgendaScreenProps } from '../navigation/types.ts';
import { Ionicons } from '@expo/vector-icons';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';

const WINDOW_DAYS = 60;

interface Section {
  key: string;
  title: string;
  data: EventInstance[];
}

export function CalendarAgendaScreen({ navigation }: CalendarAgendaScreenProps) {
  const styles = useStyles();
  const t = useTheme();
  const [sections, setSections] = useState<Section[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const fetch = useCallback(async () => {
    try {
      const from = new Date().toISOString();
      const toMs = Date.now() + WINDOW_DAYS * 86_400_000;
      const to = new Date(toMs).toISOString();
      const { instances } = await eventsApi.instances({ from, to, limit: 500 });
      const groups = groupInstancesByDay(instances);
      setSections(groups.map((g) => ({ key: g.key, title: g.label, data: g.items })));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load events');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void fetch();
    }, [fetch]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    void fetch();
  }, [fetch]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderIconButton
          icon="add"
          accessibilityLabel="New event"
          onPress={() => navigation.navigate('EventEdit', {})}
        />
      ),
    });
  }, [navigation]);

  if (loading) {
    return (
      <View style={styles.skeletonWrap}>
        <Skeleton lines={6} height={48} />
      </View>
    );
  }

  return (
    <SectionList
      style={styles.container}
      sections={sections}
      keyExtractor={(item) => `${item.eventId}-${item.startUtc}`}
      renderSectionHeader={({ section }) => <Text style={styles.sectionHeader}>{section.title}</Text>}
      renderItem={({ item }) => (
        <ListRow
          title={item.title}
          subtitle={item.allDay ? 'All day' : localTimeLabel(item.startUtc)}
          trailing={
            item.rrule ? <Ionicons name="repeat" size={16} color={t.textMuted} /> : undefined
          }
          onPress={() => navigation.navigate('EventDetail', { eventId: item.eventId })}
        />
      )}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textPrimary} />
      }
      ListEmptyComponent={
        <EmptyState
          title={error || 'No upcoming events'}
          description={error ? undefined : 'Tap + to create an event.'}
          action={<Button label="New event" onPress={() => navigation.navigate('EventEdit', {})} />}
        />
      }
      contentContainerStyle={sections.length === 0 ? styles.emptyContent : undefined}
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  skeletonWrap: { flex: 1, padding: t.spaceLg, backgroundColor: t.surfacePrimary },
  emptyContent: { flexGrow: 1, justifyContent: 'center' },
  sectionHeader: {
    color: t.textSecondary,
    fontSize: t.fontSizeSm,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    backgroundColor: t.surfacePrimary,
    paddingHorizontal: t.spaceLg,
    paddingTop: t.spaceLg,
    paddingBottom: t.spaceSm,
  },
  addTxt: { color: t.textPrimary, fontSize: 28, fontWeight: '300', lineHeight: 30 },
  recur: { color: t.textMuted, fontSize: t.fontSizeMd },
}));
