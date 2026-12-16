import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { addTags, removeTag, suggestTags, tagInputError } from '@forge/sdk';
import { Chip } from '../ui/Chip.tsx';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';

/**
 * The one tag editor on the phone (F-03, AC-10): picked tags with a remove button, a box
 * that adds on Done or a comma, and up to 6 of the caller's tags as one-tap suggestions.
 * Names are trimmed and compared without case (rules in the SDK).
 */
export function TagEditor({
  tags,
  onChange,
  known = [],
  label = 'Tags',
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  known?: string[];
  label?: string;
}) {
  const t = useTheme();
  const styles = useStyles();
  const [draft, setDraft] = useState('');
  const error = draft.trim() ? tagInputError(tags, draft) : null;

  const commit = (text: string) => {
    if (!text.trim() || tagInputError(tags, text)) return;
    onChange(addTags(tags, text));
    setDraft('');
  };

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      {tags.length > 0 && (
        <View style={styles.row}>
          {tags.map((tag) => (
            <Pressable
              key={tag}
              onPress={() => onChange(removeTag(tags, tag))}
              accessibilityRole="button"
              accessibilityLabel={`Remove tag ${tag}`}
              style={styles.tag}
            >
              <Text style={styles.tagText}>#{tag}</Text>
              <Ionicons name="close" size={14} color={t.textMuted} />
            </Pressable>
          ))}
        </View>
      )}
      <TextInput
        value={draft}
        onChangeText={(v) => {
          if (v.includes(',')) {
            const cut = v.lastIndexOf(',');
            commit(v.slice(0, cut));
            setDraft(v.slice(cut + 1));
          } else {
            setDraft(v);
          }
        }}
        onSubmitEditing={() => commit(draft)}
        onBlur={() => commit(draft)}
        submitBehavior="submit"
        returnKeyType="done"
        autoCapitalize="none"
        placeholder="Add a tag"
        placeholderTextColor={t.textMuted}
        accessibilityLabel={label}
        style={styles.input}
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {known.length > 0 && (
        <View style={[styles.row, styles.suggest]}>
          {suggestTags(known, tags, draft, 6).map((name) => (
            <Chip key={name} label={`#${name}`} active={false} onPress={() => commit(name)} />
          ))}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  label: { color: t.textSecondary, fontSize: t.fontSizeSm, marginBottom: t.spaceSm },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm },
  suggest: { marginTop: t.spaceSm },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    borderRadius: 16,
    backgroundColor: t.surfaceTertiary,
    marginBottom: t.spaceSm,
  },
  tagText: { color: t.textSecondary, fontSize: t.fontSizeSm },
  input: {
    backgroundColor: t.surfaceTertiary,
    borderWidth: 1,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceMd,
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
  },
  error: { color: t.error, fontSize: t.fontSizeSm, marginTop: 4 },
}));
