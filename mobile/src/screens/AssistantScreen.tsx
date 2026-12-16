import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  assistantAction,
  assistantChoices,
  assistantItems,
  errorMessage,
  runAssistantPlayerAction,
  waitForTodoJob,
  type AssistantReply,
} from '@forge/sdk';
import { KeyboardAvoidingScreen } from '../components/ui/KeyboardAvoidingScreen.tsx';
import {
  blankConversation,
  conversationTitle,
  useAssistant,
  useConversations,
  usePlayer,
  type AssistantEntry,
} from '@forge/sdk-react';
import { Ionicons } from '@expo/vector-icons';
import type { AssistantConversation } from '@forge/sdk';
import { ChatsSheet } from '../components/assistant/ChatsSheet.tsx';
import {
  mobileCalculation,
  openCalculatorWith,
  runMobileAssistantAction,
  type MobileReplyEffect,
} from '../state/assistantActions.ts';
import { calculatorStore } from '../state/calculatorStore.ts';
import { navigateToTarget, navigationRef, openLibrary } from '../navigation/navigationRef.ts';
import type { AssistantScreenProps } from '../navigation/types.ts';
import { assistantEntryModel } from '../state/assistantModel.ts';
import { resolveAssistantRoute } from '../state/assistantRoute.ts';
import { padForClip } from '../state/textPad.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { Button } from '../components/ui/Button.tsx';

const SUGGESTIONS = ['What can you do?', "What's on my to-do list?", "Read me today's brief"];

/** The automation owner's to-do change: "Saving…", then "Saved" or the error (AC-209). */
function TodoJobLine({ reply, style, errorStyle }: { reply: AssistantReply; style: object; errorStyle: object }) {
  const action = assistantAction(reply);
  const jobId = action?.type === 'todo_job' ? action.jobId : null;
  const pollAfter = action?.type === 'todo_job' ? action.pollAfterMs : 500;
  const [text, setText] = useState<{ t: string; failed: boolean }>({ t: 'Saving…', failed: false });
  useEffect(() => {
    if (!jobId) return;
    const ctrl = new AbortController();
    waitForTodoJob(jobId, pollAfter, { signal: ctrl.signal })
      .then(() => setText({ t: 'Saved', failed: false }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setText({ t: errorMessage(e, 'Could not save the change.'), failed: true });
      });
    return () => ctrl.abort();
  }, [jobId, pollAfter]);
  if (!jobId) return null;
  return <Text style={[style, text.failed && errorStyle]}>{padForClip(text.t)}</Text>;
}

const SEARCH_DELAY_MS = 250;

/**
 * The phone's Assistant page (fix list 72 + 79, like the web's /assistant): saved chats with a
 * picker, New chat, rename and delete. It opens the most recent chat, or starts one when there
 * are none; every message is kept by the server.
 */
export function AssistantScreen({ navigation }: AssistantScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQuery(searchText.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [searchText]);
  const list = useConversations(query);
  const [activeId, setActiveId] = useState<number | undefined>(undefined);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // New chat: an empty untitled chat already in the list is reused.
  const creating = useRef(false);
  const newChat = useCallback(async () => {
    const blank = blankConversation(list.items);
    if (blank) {
      setActiveId(blank.id);
      return;
    }
    if (creating.current) return;
    creating.current = true;
    try {
      setStartError(null);
      const c = await list.create();
      setActiveId(c.id);
    } catch (e) {
      setStartError(errorMessage(e, 'Could not start a new chat.'));
    } finally {
      creating.current = false;
    }
  }, [list]);

  // First open: the most recent chat, or a new one when there are none.
  useEffect(() => {
    if (activeId !== undefined || !list.ready || query || list.error) return;
    const latest = list.items[0];
    if (latest) setActiveId(latest.id);
    else void newChat();
  }, [activeId, list.ready, list.items, list.error, query, newChat]);

  const onDeleted = useCallback(
    (id: number) => {
      if (id !== activeId) return;
      setActiveId(list.items.find((c) => c.id !== id)?.id);
    },
    [activeId, list.items],
  );

  const onConversation = useCallback((c: AssistantConversation) => list.upsert(c), [list]);
  // While a search hides the open chat, the picker keeps its title.
  const lastTitle = useRef<{ id: number; title: string } | null>(null);
  const active = list.items.find((c) => c.id === activeId);
  if (active) lastTitle.current = { id: active.id, title: conversationTitle(active) };
  const pickerLabel = active
    ? conversationTitle(active)
    : lastTitle.current && lastTitle.current.id === activeId
      ? lastTitle.current.title
      : 'Chats';

  const problem = startError ?? (activeId === undefined ? list.error : null);
  return (
    <View style={styles.container}>
      <View style={styles.chatBar}>
        <Pressable
          onPress={() => setPickerOpen(true)}
          style={({ pressed }) => [styles.picker, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`Pick a chat. Open: ${pickerLabel}`}
          testID="assistant-chat-picker"
        >
          <Ionicons name="chatbubbles-outline" size={18} color={t.textSecondary} />
          <Text style={styles.pickerText} numberOfLines={1}>
            {padForClip(pickerLabel)}
          </Text>
          <Ionicons name="chevron-down" size={16} color={t.textMuted} />
        </Pressable>
        <Button variant="tonal" dense label="New chat" onPress={() => void newChat()} />
      </View>
      {problem ? <Text style={styles.problem}>{padForClip(problem)}</Text> : null}
      {activeId !== undefined ? (
        <AssistantConversationView
          key={activeId}
          navigation={navigation}
          conversationId={activeId}
          onConversation={onConversation}
        />
      ) : !problem ? (
        <View style={styles.thinking}>
          <ActivityIndicator color={t.textMuted} />
        </View>
      ) : null}
      <ChatsSheet
        visible={pickerOpen}
        onClose={() => setPickerOpen(false)}
        list={list}
        activeId={activeId}
        search={searchText}
        onSearch={setSearchText}
        onSelect={(id) => {
          setPickerOpen(false);
          setActiveId(id);
        }}
        onDeleted={onDeleted}
      />
    </View>
  );
}

interface ConversationViewProps {
  navigation: AssistantScreenProps['navigation'];
  conversationId: number;
  onConversation: (c: AssistantConversation) => void;
}

/** One saved conversation: its messages, the reply cards and the composer. */
function AssistantConversationView({ navigation, conversationId, onConversation }: ConversationViewProps) {
  const t = useTheme();
  const styles = useStyles();
  const { entries, busy, send, confirm, cancel, loading, loadError, hasEarlier, loadEarlier } = useAssistant({
    conversationId,
    onConversation,
  });
  const player = usePlayer();
  const playerRef = useRef(player);
  useEffect(() => {
    playerRef.current = player;
  }, [player]);
  const [effects, setEffects] = useState<Map<AssistantReply, MobileReplyEffect>>(new Map());
  const [draft, setDraft] = useState('');
  const listRef = useRef<FlatList<AssistantEntry>>(null);
  const loadingEarlier = useRef(false);

  /** Follow a route from a reply. Returns false when the app has no such page. */
  const open = useCallback(
    (path: string | undefined): boolean => {
      const nav = resolveAssistantRoute(path);
      if (!nav) return false;
      switch (nav.kind) {
        case 'target':
          return navigateToTarget(nav.target);
        case 'tab':
          if (!navigationRef.isReady()) return false;
          navigationRef.navigate('Tabs', { screen: nav.tab } as never);
          return true;
        case 'search':
          if (!navigationRef.isReady()) return false;
          navigationRef.navigate('Search');
          return true;
        case 'more':
          navigation.navigate(nav.screen);
          return true;
        case 'library':
          return openLibrary(nav.nav);
      }
    },
    [navigation],
  );

  // M-26 client actions: the reader opens and this phone's player plays, pauses or skips.
  const act = useCallback(
    (reply: AssistantReply | null) => {
      if (!reply) return;
      if (reply.data?.kind === 'navigate' && reply.page) open(reply.page.path);
      const effect = runMobileAssistantAction(reply, {
        player: playerRef.current,
        open,
        calculator: calculatorStore,
        later: (e) => setEffects((prev) => new Map(prev).set(reply, e)),
      });
      if (effect) setEffects((prev) => new Map(prev).set(reply, effect));
    },
    [open],
  );

  const submit = useCallback(
    async (text: string) => {
      setDraft('');
      act(await send(text));
    },
    [send, act],
  );

  const renderEntry = useCallback(
    ({ item: entry }: { item: AssistantEntry }) => {
      if (entry.role === 'user') {
        return (
          <View style={styles.userRow}>
            <Text style={styles.userBubble}>{padForClip(entry.text)}</Text>
          </View>
        );
      }
      const reply = entry.reply;
      const failed = entry.error || reply?.status === 'failed';
      const items = reply ? assistantItems(reply) : [];
      const pending = reply?.status === 'needs_confirmation' && !!reply.confirmToken && !entry.resolved;
      const action = assistantAction(reply);
      const calc = action?.type === 'calculate' ? mobileCalculation(action.expression, action.angle) : null;
      const choices = assistantChoices(reply);
      const effect = reply ? effects.get(reply) : undefined;
      const page =
        reply?.page && reply.data?.kind !== 'navigate' && reply.data?.kind !== 'calculate' ? reply.page : null;
      const pageOpens = page ? resolveAssistantRoute(page.path) !== null : false;
      const modelLine = assistantEntryModel(entry);
      return (
        <View style={styles.replyCol}>
          <Text style={[styles.replyBubble, failed && styles.failedBubble]}>{padForClip(entry.text)}</Text>
          {items.length > 0 && (
            <View style={styles.items}>
              {items.map((item, i) => {
                const routable = resolveAssistantRoute(item.route) !== null;
                return (
                  <Pressable
                    key={i}
                    disabled={!routable}
                    onPress={() => open(item.route)}
                    style={({ pressed }) => [styles.item, i > 0 && styles.itemSep, pressed && styles.pressed]}
                  >
                    <Text style={styles.itemTitle} numberOfLines={1}>{padForClip(item.title)}</Text>
                    {item.subtitle ? (
                      <Text style={styles.itemSub} numberOfLines={1}>{padForClip(item.subtitle)}</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
          {calc && action?.type === 'calculate' && (
            <View style={styles.items}>
              <View style={styles.item}>
                <Text style={styles.itemSub}>{padForClip(action.expression + (action.angle === 'deg' ? ' (degrees)' : ''))}</Text>
                <Text style={calc.ok ? styles.calcAnswer : styles.calcError}>
                  {padForClip(calc.line)}
                </Text>
              </View>
              <View style={[styles.item, styles.actions]}>
                <Button
                  variant="secondary"
                  label="Open in Calculator"
                  onPress={() => void openCalculatorWith(calculatorStore, action.expression, action.angle, open)}
                />
              </View>
            </View>
          )}
          {choices.length > 0 && (
            <View style={styles.items}>
              {choices.map((c, i) => (
                <Pressable
                  key={i}
                  disabled={busy || (!!c.confirmToken && !!entry.resolved)}
                  onPress={() => {
                    if (c.tracks) runAssistantPlayerAction(player, { type: 'play', tracks: c.tracks });
                    else if (c.confirmToken) void confirm(entry.id, c.confirmToken).then(act);
                  }}
                  style={({ pressed }) => [styles.item, i > 0 && styles.itemSep, pressed && styles.pressed]}
                >
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {padForClip(c.tracks ? `Play: ${c.label}` : `Mark done: ${c.label}`)}
                  </Text>
                  {c.subtitle ? <Text style={styles.itemSub} numberOfLines={1}>{padForClip(c.subtitle)}</Text> : null}
                </Pressable>
              ))}
            </View>
          )}
          {reply && <TodoJobLine reply={reply} style={styles.modelLine} errorStyle={styles.failedBubble} />}
          {effect?.note ? <Text style={styles.modelLine}>{padForClip(effect.note)}</Text> : null}
          {page && pageOpens && (
            <View style={styles.actions}>
              <Button variant="secondary" label={`Open ${page.label}`} onPress={() => open(page.path)} />
            </View>
          )}
          {modelLine ? <Text style={styles.modelLine}>{padForClip(modelLine)}</Text> : null}
          {pending && (
            <View style={styles.actions}>
              <Button variant="danger" label="Confirm" disabled={busy} onPress={() => void confirm(entry.id).then(act)} />
              <Button variant="ghost" label="Cancel" disabled={busy} onPress={() => cancel(entry.id)} />
            </View>
          )}
        </View>
      );
    },
    [styles, busy, open, confirm, cancel, effects, player, act],
  );

  return (
    <KeyboardAvoidingScreen>
      <FlatList
        ref={listRef}
        data={entries}
        keyExtractor={(e) => String(e.id)}
        renderItem={renderEntry}
        contentContainerStyle={styles.list}
        onContentSizeChange={() => {
          // Loading earlier messages adds them on top: stay where the reader is.
          if (!loadingEarlier.current) listRef.current?.scrollToEnd({ animated: true });
          loadingEarlier.current = false;
        }}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          hasEarlier ? (
            <View style={styles.earlier}>
              <Button
                variant="ghost"
                dense
                label="Earlier messages"
                onPress={() => {
                  loadingEarlier.current = true;
                  void loadEarlier();
                }}
              />
            </View>
          ) : loadError ? (
            <Text style={[styles.modelLine, styles.failedBubble]}>{padForClip(loadError)}</Text>
          ) : null
        }
        ListEmptyComponent={
          loading ? (
            <View style={styles.thinking}>
              <ActivityIndicator color={t.textMuted} />
            </View>
          ) : (
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {padForClip(
                'I can open pages, explain Forge, search, handle your notes, events and to-dos, play music, convert currencies and work out sums.',
              )}
            </Text>
            <View style={styles.chips}>
              {SUGGESTIONS.map((s) => (
                <Pressable key={s} onPress={() => void submit(s)} style={styles.chip}>
                  <Text style={styles.chipText}>{padForClip(s)}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          )
        }
        ListFooterComponent={
          busy ? (
            <View style={styles.thinking}>
              <ActivityIndicator color={t.textMuted} />
              <Text style={styles.thinkingText}>{padForClip('Thinking…')}</Text>
            </View>
          ) : null
        }
      />
      <View style={styles.composer}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder="Ask or tell me what to do"
          placeholderTextColor={t.textMuted}
          maxLength={500}
          style={styles.input}
          returnKeyType="send"
          onSubmitEditing={() => void submit(draft)}
          accessibilityLabel="Message the assistant"
        />
        <Button label="Send" onPress={() => void submit(draft)} disabled={busy || !draft.trim()} />
      </View>
    </KeyboardAvoidingScreen>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  chatBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  picker: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
  },
  pickerText: { flex: 1, color: t.textPrimary, fontSize: t.fontSizeMd },
  problem: { color: t.error, paddingHorizontal: t.spaceLg, paddingVertical: t.spaceSm },
  earlier: { alignItems: 'center' },
  list: { padding: t.spaceLg, gap: t.spaceMd, flexGrow: 1 },
  userRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: '85%',
    backgroundColor: t.accent,
    color: t.onAccent,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    fontSize: t.fontSizeMd,
    overflow: 'hidden',
  },
  replyCol: { alignItems: 'flex-start', gap: t.spaceSm, maxWidth: '90%' },
  replyBubble: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    fontSize: t.fontSizeMd,
    overflow: 'hidden',
  },
  failedBubble: { color: t.error },
  calcAnswer: { color: t.textPrimary, fontSize: t.fontSizeLg, fontWeight: '600' },
  calcError: { color: t.error, fontSize: t.fontSizeMd },
  modelLine: { color: t.textMuted, fontSize: t.fontSizeXs, paddingHorizontal: t.spaceXs },
  items: {
    alignSelf: 'stretch',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    overflow: 'hidden',
  },
  item: { paddingHorizontal: t.spaceMd, paddingVertical: t.spaceSm },
  itemSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.borderDefault },
  pressed: { backgroundColor: t.surfaceTertiary },
  itemTitle: { color: t.textPrimary, fontSize: t.fontSizeMd },
  itemSub: { color: t.textMuted, fontSize: t.fontSizeSm },
  actions: { flexDirection: 'row', gap: t.spaceSm },
  empty: { gap: t.spaceMd },
  emptyText: { color: t.textSecondary, fontSize: t.fontSizeMd },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm },
  chip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: 999,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceXs,
  },
  chipText: { color: t.textSecondary, fontSize: t.fontSizeSm },
  thinking: { flexDirection: 'row', alignItems: 'center', gap: t.spaceSm, paddingTop: t.spaceMd },
  thinkingText: { color: t.textMuted },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    padding: t.spaceSm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.borderDefault,
    backgroundColor: t.surfaceSecondary,
  },
  input: {
    flex: 1,
    color: t.textPrimary,
    backgroundColor: t.surfacePrimary,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    fontSize: t.fontSizeMd,
  },
}));
