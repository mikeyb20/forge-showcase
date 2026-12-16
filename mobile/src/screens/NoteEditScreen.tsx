import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { Text, View, type TextStyle } from 'react-native';
import {
  PICKABLE_NOTE_KINDS,
  noteFieldsError,
  noteKindLabel,
  notesApi,
  type Note,
  type NoteKind,
} from '@forge/sdk';
import { useMyProjects, useTagNames } from '@forge/sdk-react';
import { Button } from '../components/ui/Button.tsx';
import { Chip } from '../components/ui/Chip.tsx';
import { Input } from '../components/ui/Input.tsx';
import { TagEditor } from '../components/notes/TagEditor.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import type { NoteEditScreenProps } from '../navigation/types.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';
import { noteFormOf, saveNoteEdit, type NoteForm } from '../state/noteConflict.ts';

/** Create or edit a note: title, kind, link, project and Markdown body (hub M-05). */
export function NoteEditScreen({ route, navigation }: NoteEditScreenProps) {
  const noteId = route.params?.noteId;
  const createState = route.params?.state;
  const styles = useStyles();
  const projects = useMyProjects();
  const tagNames = useTagNames();
  const [tags, setTags] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [bodyMd, setBodyMd] = useState('');
  const [kind, setKind] = useState<NoteKind>('note');
  const [url, setUrl] = useState('');
  const [projectId, setProjectId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(!!noteId);
  const [saving, setSaving] = useState(false);
  // E14: the updatedAt this edit is based on; the server refuses a save if the note changed
  // since. `conflict` holds that newer version until he picks a side.
  const [base, setBase] = useState<string | undefined>(undefined);
  const [conflict, setConflict] = useState<Note | null>(null);

  const showForm = useCallback((f: NoteForm) => {
    setTitle(f.title);
    setBodyMd(f.bodyMd);
    setKind(f.kind);
    setUrl(f.url);
    setProjectId(f.projectId);
    setTags(f.tags);
  }, []);

  useEffect(() => {
    if (!noteId) return;
    let active = true;
    notesApi
      .get(noteId)
      .then((n) => {
        if (!active) return;
        showForm(noteFormOf(n));
        setBase(n.updatedAt);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : 'Failed to load note');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [noteId, showForm]);

  useLayoutEffect(() => {
    navigation.setOptions({ title: noteId ? 'Edit Note' : 'New Note' });
  }, [navigation, noteId]);

  async function save(onBase: string | undefined = base) {
    const problem = noteFieldsError({ title, kind, url });
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError('');
    setConflict(null);
    const link = url.trim();
    try {
      if (noteId) {
        const out = await saveNoteEdit(noteId, { title, bodyMd, kind, url, projectId, tags }, onBase);
        if (out.kind !== 'saved') {
          if (out.kind === 'conflict') setConflict(out.theirs);
          else setError(out.message);
          setSaving(false);
          return;
        }
      } else {
        await notesApi.create({
          title: title.trim(),
          bodyMd,
          kind,
          ...(link ? { url: link } : {}),
          ...(projectId !== null ? { projectId } : {}),
          ...(tags.length > 0 ? { tags } : {}),
          ...(createState ? { state: createState } : {}),
        });
      }
      navigation.goBack(); // list refetches on focus
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save note');
      setSaving(false);
    }
  }

  // Keep mine: save this form again, on top of the other device's save.
  function keepMine() {
    if (!conflict) return;
    setBase(conflict.updatedAt);
    void save(conflict.updatedAt);
  }

  // Load theirs: drop this edit and show the other device's version.
  function loadTheirs() {
    if (!conflict) return;
    showForm(noteFormOf(conflict));
    setBase(conflict.updatedAt);
    setConflict(null);
  }

  // An imported report keeps its kind; the picker offers only the kinds a person can choose.
  const kinds = kind === 'report' ? (['report'] as NoteKind[]) : PICKABLE_NOTE_KINDS;

  return (
    <KeyboardScroll style={styles.container} contentContainerStyle={styles.content}>
      {conflict ? (
        <View style={styles.conflict} accessibilityRole="alert">
          <Text style={styles.conflictTitle}>Changed on another device</Text>
          <Text style={styles.conflictText}>
            This note was saved somewhere else after you opened it. Keep your version, or load the
            other one (your changes here are dropped).
          </Text>
          <View style={styles.conflictButtons}>
            <Button label="Keep mine" onPress={keepMine} loading={saving} />
            <Button label="Load theirs" variant="ghost" onPress={loadTheirs} disabled={saving} />
          </View>
        </View>
      ) : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Input label="Title" value={title} onChangeText={setTitle} placeholder="Title" />
      <View style={styles.gap} />
      <Text style={styles.label}>Kind</Text>
      <View style={styles.chips}>
        {kinds.map((k) => (
          <Chip key={k} label={noteKindLabel(k)} active={kind === k} onPress={() => setKind(k)} />
        ))}
      </View>
      <View style={styles.gap} />
      <Input
        label={kind === 'bookmark' ? 'Link' : 'Link (optional)'}
        value={url}
        onChangeText={setUrl}
        placeholder="https://"
        autoCapitalize="none"
      />
      <View style={styles.gap} />
      <Text style={styles.label}>Project</Text>
      <View style={styles.chips}>
        <Chip label="No project" active={projectId === null} onPress={() => setProjectId(null)} />
        {projects.map((p) => (
          <Chip key={p.id} label={p.title} active={projectId === p.id} onPress={() => setProjectId(p.id)} />
        ))}
      </View>
      <View style={styles.gap} />
      <TagEditor tags={tags} onChange={setTags} known={tagNames.names} />
      <View style={styles.gap} />
      <Input
        label="Body (Markdown)"
        value={bodyMd}
        onChangeText={setBodyMd}
        placeholder="Write your note..."
        multiline
        minLines={3}
      />
      <View style={styles.gap} />
      <Button
        label={saving ? 'Saving…' : 'Save'}
        onPress={() => void save()}
        loading={saving}
        disabled={loading || !title.trim()}
        fullWidth
      />
    </KeyboardScroll>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceLg, paddingBottom: 40 },
  gap: { height: 16 },
  label: { color: t.textSecondary, fontSize: t.fontSizeSm, marginBottom: t.spaceSm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm },
  conflict: {
    padding: t.spaceMd,
    marginBottom: t.spaceMd,
    borderRadius: t.radMd,
    borderWidth: 1,
    borderColor: t.warning,
    backgroundColor: t.surfaceSecondary,
    gap: t.spaceSm,
  },
  conflictTitle: { color: t.textPrimary, fontSize: t.fontSizeMd, fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'] },
  conflictText: { color: t.textSecondary, fontSize: t.fontSizeSm },
  conflictButtons: { flexDirection: 'row', gap: t.spaceMd },
  error: {
    color: t.error,
    fontSize: t.fontSizeSm,
    marginBottom: t.spaceMd,
  },
}));
