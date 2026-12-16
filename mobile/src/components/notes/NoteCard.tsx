import { Pressable, Text, View } from 'react-native';
import { noteCardFacts, type Note } from '@forge/sdk';
import { makeStyles } from '../../theme/makeStyles.ts';
import { padForClip } from '../../state/textPad.ts';
import { noteCardLabel } from '../../state/noteCardLabel.ts';

interface NoteCardProps {
  note: Note;
  onPress: () => void;
}

/** One note in the phone Notes list (F-34, AC-149): the web card's facts as a bordered card. */
export function NoteCard({ note, onPress }: NoteCardProps) {
  const styles = useStyles();
  const facts = noteCardFacts(note);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={noteCardLabel(facts)}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.top}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {padForClip(facts.title)}
        </Text>
        <Text style={styles.date} maxFontSizeMultiplier={1.3}>
          {facts.date}
        </Text>
      </View>
      {facts.preview ? (
        <Text style={styles.preview} numberOfLines={1} maxFontSizeMultiplier={1.3}>
          {padForClip(facts.preview)}
        </Text>
      ) : null}
      <View style={styles.kind}>
        <Text style={styles.kindText} maxFontSizeMultiplier={1.3}>
          {facts.kindLabel}
        </Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  card: {
    backgroundColor: t.surfaceSecondary,
    borderWidth: 1,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd + 2,
    paddingVertical: t.spaceMd - 2,
  },
  pressed: { backgroundColor: t.surfaceTertiary },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: t.spaceSm },
  title: { flex: 1, color: t.textPrimary, fontSize: t.fontSizeMd, fontWeight: '600' },
  date: { color: t.textMuted, fontSize: t.fontSizeXs },
  preview: { color: t.textSecondary, fontSize: t.fontSizeSm, marginTop: 2 },
  kind: {
    alignSelf: 'flex-start',
    marginTop: t.spaceSm - 2,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radSm,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  kindText: { color: t.textMuted, fontSize: 11, fontWeight: '500' },
}));
