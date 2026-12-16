import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import Markdown from 'react-native-markdown-display';
import { onMarkdownLinkPress, openUserLink } from '../navigation/openLink.ts';
import {
  formatReportDate,
  isHttpUrl,
  isImportedNote,
  noteKindLabel,
  noteStateActions,
  noteStateForAction,
  type NoteStateAction,
  loadReportNeighbours,
  notesApi,
  reportKindLabel,
  stripLeadingTitle,
  type Note,
  type ReportNeighbours,
} from '@forge/sdk';
import { useMyProjects } from '@forge/sdk-react';
import { Button } from '../components/ui/Button.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { useFontName } from '../theme/FontContext.ts';
import { applyFont } from '../theme/applyFont.ts';
import type { NoteDetailScreenProps } from '../navigation/types.ts';
import { padForClip } from '../state/textPad.ts';
import {
  markdownRules,
  markdownStyles,
  readingMarkdownStyles,
} from '../components/markdownTheme.tsx';

export function NoteDetailScreen({ route, navigation }: NoteDetailScreenProps) {
  const { noteId } = route.params;
  const styles = useStyles();
  const t = useTheme();
  const font = useFontName();
  const [note, setNote] = useState<Note | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const projects = useMyProjects();

  const load = useCallback(() => {
    let active = true;
    notesApi
      .get(noteId)
      .then((n) => {
        if (active) setNote(n);
      })
      .catch((e: unknown) => {
        Alert.alert('Failed to load note', e instanceof Error ? e.message : 'Unknown error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [noteId]);

  useFocusEffect(load); // refetch after edit returns

  // Imported reports open in the reader: read-only (AC-57), previous/next (AC-56).
  const isReport = note !== null && isImportedNote(note);
  const [neighbours, setNeighbours] = useState<ReportNeighbours>({ newer: null, older: null });
  useEffect(() => {
    if (!isReport) return;
    let active = true;
    loadReportNeighbours(noteId)
      .then((n) => {
        if (active) setNeighbours(n);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [isReport, noteId]);

  useLayoutEffect(() => {
    if (note === null) return;
    if (isReport) {
      navigation.setOptions({ title: reportKindLabel(note.source), headerRight: () => null });
      return;
    }
    navigation.setOptions({
      headerRight: () => (
        <Pressable onPress={() => navigation.navigate('NoteEdit', { noteId })} hitSlop={12}>
          <Text style={{ color: t.accent, fontSize: t.fontSizeMd }}>{padForClip('Edit')}</Text>
        </Pressable>
      ),
    });
  }, [navigation, noteId, t, note, isReport]);

  function confirmDelete() {
    Alert.alert('Delete note?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await notesApi.remove(noteId);
            navigation.goBack();
          } catch (e) {
            Alert.alert('Delete failed', e instanceof Error ? e.message : 'Unknown error');
          }
        },
      },
    ]);
  }

  // File and Archive (AC-07): the item leaves the Inbox, whose list and count refetch on focus.
  async function applyState(action: NoteStateAction) {
    setActing(true);
    try {
      await notesApi.update(noteId, { state: noteStateForAction(action) });
      navigation.goBack();
    } catch (e) {
      Alert.alert('Update failed', e instanceof Error ? e.message : 'Unknown error');
      setActing(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator color={t.textPrimary} />
      </View>
    );
  }

  if (!note) {
    return (
      <View style={styles.loadingWrap}>
        <Text style={styles.body}>Note not found.</Text>
      </View>
    );
  }

  if (isReport) {
    const go = (n: Note | null) => n && navigation.replace('NoteDetail', { noteId: n.id });
    return (
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <Text style={styles.meta}>{formatReportDate(note.createdAt)}</Text>
        <Text style={styles.readerTitle}>{note.title || 'Untitled'}</Text>
        <Markdown style={applyFont(readingMarkdownStyles(t), font)} rules={markdownRules} onLinkPress={onMarkdownLinkPress}>
          {stripLeadingTitle(note.bodyMd, note.title)}
        </Markdown>
        <View style={styles.pager}>
          <Pressable
            onPress={() => go(neighbours.older)}
            disabled={!neighbours.older}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Previous report"
          >
            <Text style={[styles.pagerText, !neighbours.older && styles.pagerOff]}>
              {padForClip('‹ Previous')}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => go(neighbours.newer)}
            disabled={!neighbours.newer}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Next report"
          >
            <Text style={[styles.pagerText, !neighbours.newer && styles.pagerOff]}>
              {padForClip('Next ›')}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    );
  }

  const projectTitle =
    note.projectId !== null ? (projects.find((p) => p.id === note.projectId)?.title ?? null) : null;
  const link = note.url && isHttpUrl(note.url) ? note.url : null;
  const metaParts = [
    noteKindLabel(note.kind),
    note.state === 'inbox' ? 'In inbox' : note.state === 'archived' ? 'Archived' : null,
    projectTitle ? `Project: ${projectTitle}` : null,
  ].filter(Boolean);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.meta}>{metaParts.join(' · ')}</Text>
      <Text style={styles.title}>{note.title || 'Untitled'}</Text>
      {note.tags.length > 0 && (
        <Text style={styles.tags} accessibilityLabel={`Tags: ${note.tags.join(', ')}`}>
          {note.tags.map((tg) => `#${tg}`).join('  ')}
        </Text>
      )}
      {link && (
        // A bookmark shows its link as a button that opens the browser (UI/UX notes).
        <View style={styles.linkWrap}>
          <Button
            variant="secondary"
            label="Open link"
            onPress={() => openUserLink(link)}
            fullWidth
          />
          <Text style={styles.linkText} numberOfLines={1}>
            {link}
          </Text>
        </View>
      )}
      <Markdown style={applyFont(markdownStyles(t), font)} rules={markdownRules} onLinkPress={onMarkdownLinkPress}>
        {note.bodyMd}
      </Markdown>
      <View style={styles.gap} />
      {noteStateActions(note.state).map((action) => (
        <View key={action} style={styles.action}>
          <Button
            variant={action === 'file' ? 'primary' : 'secondary'}
            label={action === 'file' ? 'File' : 'Archive'}
            onPress={() => void applyState(action)}
            disabled={acting}
            fullWidth
          />
        </View>
      ))}
      <View style={styles.gap} />
      <Button variant="danger" label="Delete" onPress={confirmDelete} fullWidth />
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceLg, paddingBottom: 40 },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
  },
  title: { color: t.textPrimary, fontSize: t.fontSize2xl, fontWeight: '600', marginBottom: 12 },
  body: { color: t.textSecondary, fontSize: t.fontSizeMd, lineHeight: 22 },
  gap: { height: 24 },
  action: { marginBottom: t.spaceSm },
  linkWrap: { marginBottom: 16, gap: 6 },
  linkText: { color: t.textMuted, fontSize: t.fontSizeSm },
  meta: { color: t.textMuted, fontSize: t.fontSizeSm, marginBottom: 6 },
  tags: { color: t.accent, fontSize: t.fontSizeSm, marginTop: -6, marginBottom: 12 },
  readerTitle: {
    color: t.textPrimary,
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '700',
    marginBottom: 16,
  },
  pager: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 28,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: t.borderSubtle,
  },
  pagerText: { color: t.accent, fontSize: t.fontSizeMd, fontWeight: '600' },
  pagerOff: { color: t.textMuted, opacity: 0.5 },
}));
