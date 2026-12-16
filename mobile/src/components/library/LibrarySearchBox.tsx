import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { libraryApi, type LibrarySuggestion } from '@forge/sdk';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { padForClip } from '../../state/textPad.ts';

interface Props {
  initial: string;
  placeholder: string;
  onSearch: (pattern: string) => void;
  /** Book to suggest titles from while typing (a book's page, AC-257). */
  suggestBook?: string;
  onOpenSuggestion?: (path: string) => void;
}

/** The Library search field; on a book's page it suggests titles while typing. */
export function LibrarySearchBox({ initial, placeholder, onSearch, suggestBook, onOpenSuggestion }: Props) {
  const t = useTheme();
  const styles = useStyles();
  const [value, setValue] = useState(initial);
  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<LibrarySuggestion[]>([]);
  const term = value.trim();
  const want = !!suggestBook && focused && term.length >= 2;

  useEffect(() => setValue(initial), [initial]);

  useEffect(() => {
    if (!suggestBook || !want) {
      setSuggestions([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void libraryApi.suggest(suggestBook, term).then((s) => {
        if (live) setSuggestions(s);
      });
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term, suggestBook, want]);

  function submit() {
    setFocused(false);
    if (term) onSearch(term);
  }

  function pick(s: LibrarySuggestion) {
    setFocused(false);
    if (s.kind === 'article' && s.path && onOpenSuggestion) onOpenSuggestion(s.path);
    else {
      setValue(s.term);
      onSearch(s.term);
    }
  }

  return (
    <View>
      <View style={styles.field}>
        <Ionicons name="search" size={18} color={t.textMuted} />
        <TextInput
          value={value}
          onChangeText={setValue}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onSubmitEditing={submit}
          placeholder={placeholder}
          placeholderTextColor={t.textMuted}
          returnKeyType="search"
          autoCorrect={false}
          accessibilityLabel={placeholder}
          style={styles.input}
        />
        {value.length > 0 && (
          <Pressable onPress={() => setValue('')} hitSlop={8} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={t.textMuted} />
          </Pressable>
        )}
      </View>
      {want && suggestions.length > 0 && (
        <View style={styles.list} accessibilityRole="list">
          {suggestions.map((s) => (
            <Pressable
              key={`${s.kind}:${s.path ?? s.term}`}
              onPress={() => pick(s)}
              style={({ pressed }) => [styles.item, pressed && styles.pressed]}
              accessibilityRole="button"
            >
              <Ionicons name={s.kind === 'article' ? 'document-text-outline' : 'search'} size={16} color={t.textMuted} />
              <Text style={styles.itemText} numberOfLines={1}>
                {padForClip(s.label)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    backgroundColor: t.surfaceTertiary,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
  },
  input: { flex: 1, color: t.textPrimary, fontSize: t.fontSizeMd, paddingVertical: t.spaceMd },
  list: {
    marginTop: t.spaceXs,
    backgroundColor: t.surfaceSecondary,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    overflow: 'hidden',
  },
  item: { flexDirection: 'row', alignItems: 'center', gap: t.spaceSm, paddingHorizontal: t.spaceMd, paddingVertical: t.spaceMd },
  pressed: { backgroundColor: t.surfaceTertiary },
  itemText: { flex: 1, color: t.textPrimary, fontSize: t.fontSizeMd },
}));
