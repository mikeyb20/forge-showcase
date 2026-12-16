import { useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { noteKindLabel, notesApi } from '@forge/sdk';
import { Button } from '../components/ui/Button.tsx';
import { Input } from '../components/ui/Input.tsx';
import { TagEditor } from '../components/notes/TagEditor.tsx';
import { useTagNames } from '@forge/sdk-react';
import { captureErrorMessage, captureRequest } from '../state/shareCapture.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { CaptureScreenProps } from '../navigation/types.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';

/**
 * Text or a link shared from another app (F-05), pre-filled: one tap on Save puts it in the
 * inbox (AC-19, AC-20). On failure the draft stays here and the message says why (AC-23).
 */
export function CaptureScreen({ route, navigation }: CaptureScreenProps) {
  const styles = useStyles();
  const { draft } = route.params;
  const [title, setTitle] = useState(draft.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  // Flow A: tags are optional at capture (AC-10).
  const [tags, setTags] = useState<string[]>([]);
  const tagNames = useTagNames();

  async function save() {
    setSaving(true);
    setError('');
    try {
      await notesApi.create({ ...captureRequest(draft, title), ...(tags.length > 0 ? { tags } : {}) });
      setSaved(true);
      setTimeout(() => navigation.goBack(), 700);
    } catch (e) {
      setError(captureErrorMessage(e));
      setSaving(false);
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <KeyboardScroll contentContainerStyle={styles.content}>
        <Text style={styles.heading}>Save to Inbox</Text>
        <Text style={styles.kind}>{noteKindLabel(draft.kind)}</Text>
        {error ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <Input label="Title" value={title} onChangeText={setTitle} placeholder="Title" />
        {draft.url ? (
          <View style={styles.block}>
            <Text style={styles.label}>Link</Text>
            <Text style={styles.value} numberOfLines={2}>
              {draft.url}
            </Text>
          </View>
        ) : null}
        {draft.body ? (
          <View style={styles.block}>
            <Text style={styles.label}>Text</Text>
            <Text style={styles.value} numberOfLines={12}>
              {draft.body}
            </Text>
          </View>
        ) : null}
        <View style={styles.block}>
          <TagEditor tags={tags} onChange={setTags} known={tagNames.names} />
        </View>
        <View style={styles.actions}>
          <Button
            label={saved ? 'Saved' : saving ? 'Saving…' : 'Save'}
            onPress={save}
            loading={saving}
            disabled={saving || saved}
            fullWidth
          />
          <View style={styles.gap} />
          <Button variant="secondary" label="Cancel" onPress={() => navigation.goBack()} fullWidth />
        </View>
      </KeyboardScroll>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceLg, paddingBottom: 40, gap: t.spaceMd },
  heading: { color: t.textPrimary, fontSize: t.fontSize2xl, fontWeight: '600' },
  kind: { color: t.textMuted, fontSize: t.fontSizeSm },
  block: { gap: 4 },
  label: { color: t.textSecondary, fontSize: t.fontSizeSm },
  value: { color: t.textPrimary, fontSize: t.fontSizeMd },
  actions: { marginTop: t.spaceMd },
  gap: { height: t.spaceSm },
  error: { color: t.error, fontSize: t.fontSizeSm },
}));
