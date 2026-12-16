import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { todoErrorMessage, todosApi } from '@forge/sdk';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { changeTodo, todoRows, type TodoLists, type TodoRow } from '../state/todoList.ts';
import { padForClip } from '../state/textPad.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { TodoListScreenProps } from '../navigation/types.ts';

const OPEN_LIMIT = 100;
const DONE_LIMIT = 50;

/**
 * E12 (D-131): the phone's simple to-do list, More > To-dos. The open list and what was
 * ticked today; tap a row to tick or untick it, add one at the top. Booking, clearing and
 * the other views stay on the web.
 */
export function TodoListScreen(_props: TodoListScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const [lists, setLists] = useState<TodoLists>({ open: [], done: [] });
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  // Items whose save hasn't come back: a second tap waits for it.
  const busy = useRef(new Set<string>());

  const load = useCallback(async () => {
    try {
      const [open, done] = await Promise.all([
        todosApi.list({ status: 'open', limit: OPEN_LIMIT }),
        todosApi.list({ status: 'done', limit: DONE_LIMIT }),
      ]);
      setLists({ open: open.items, done: done.items });
      setReadOnly(open.readOnly);
      setError('');
    } catch (e) {
      setError(todoErrorMessage(e, 'Could not load the list'));
    } finally {
      setLoaded(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const store = useRef({
    get: () => listsRef.current,
    set: (fn: (l: TodoLists) => TodoLists) => {
      listsRef.current = fn(listsRef.current);
      setLists(listsRef.current);
    },
  }).current;

  const toggle = useCallback(
    async (row: TodoRow) => {
      const id = row.todo.id;
      if (busy.current.has(id)) return;
      busy.current.add(id);
      const failed = row.ticked
        ? await changeTodo(store, id, 'undone', (i) => todosApi.undone(i))
        : await changeTodo(store, id, 'done', (i) => todosApi.done(i));
      busy.current.delete(id);
      setError(failed ?? '');
    },
    [store],
  );

  async function add() {
    const line = text.trim();
    if (!line || adding) return;
    setAdding(true);
    try {
      const item = await todosApi.add(line);
      store.set((l) => ({ ...l, open: [item, ...l.open.filter((x) => x.id !== item.id)] }));
      setText('');
      setError('');
    } catch (e) {
      setError(todoErrorMessage(e, 'Could not add it'));
    } finally {
      setAdding(false);
    }
  }

  async function refresh() {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }

  if (!loaded) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }

  const rows = todoRows(lists);
  return (
    <View style={styles.container}>
      <View style={styles.addBar}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Add a to-do"
          placeholderTextColor={t.textMuted}
          style={styles.addInput}
          maxLength={500}
          returnKeyType="done"
          onSubmitEditing={() => void add()}
          editable={!readOnly}
          accessibilityLabel="New to-do"
        />
        <Button label="Add" onPress={() => void add()} loading={adding} disabled={readOnly || !text.trim()} />
      </View>
      {readOnly ? <Text style={styles.note}>{padForClip('The list is read-only right now.')}</Text> : null}
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.todo.id}
        renderItem={({ item }) => <TodoRowView row={item} disabled={readOnly} onPress={() => void toggle(item)} />}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={<EmptyState title="Nothing on the list" description="Add one above." />}
      />
    </View>
  );
}

function TodoRowView({ row, disabled, onPress }: { row: TodoRow; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  const styles = useStyles();
  const { todo, ticked } = row;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: ticked, disabled }}
      accessibilityLabel={todo.text}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Ionicons
        name={ticked ? 'checkbox' : 'square-outline'}
        size={22}
        color={ticked ? t.accent : t.textSecondary}
      />
      <View style={styles.rowText}>
        <Text style={[styles.text, ticked && styles.textDone]}>{todo.text}</Text>
        {todo.status === 'scheduled' && todo.start ? (
          <Text style={styles.meta}>{padForClip(`Booked ${todo.start}`)}</Text>
        ) : todo.stale && !ticked ? (
          <Text style={styles.meta}>{padForClip('Waiting 7+ days')}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { alignItems: 'center', justifyContent: 'center' },
  addBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    padding: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  addInput: {
    flex: 1,
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
  },
  note: { color: t.textMuted, fontSize: t.fontSizeSm, paddingHorizontal: t.spaceMd, paddingTop: t.spaceSm },
  error: { color: t.error, fontSize: t.fontSizeSm, paddingHorizontal: t.spaceMd, paddingTop: t.spaceSm },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceMd,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
  },
  pressed: { backgroundColor: t.surfaceSecondary },
  rowText: { flex: 1 },
  text: { color: t.textPrimary, fontSize: t.fontSizeMd },
  textDone: { color: t.textMuted, textDecorationLine: 'line-through' },
  meta: { color: t.textMuted, fontSize: t.fontSizeXs, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary, marginLeft: 52 },
}));
