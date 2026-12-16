import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { usersApi, type UploadFileInput } from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';
import { avatarCacheKey } from '../state/cacheKeys.ts';
import type { ProfileEditScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';

export function ProfileEditScreen({ navigation }: ProfileEditScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { user, updateUser } = useAuth();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const emailChanged = email.trim() !== (user?.email ?? '');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);

  const avatar = user ? usersApi.avatarUrl(user) : null;
  const initial = (user?.displayName ?? user?.username ?? '?').charAt(0).toUpperCase();
  const busy = submitting || uploading;

  async function pickAndUploadAvatar() {
    setError('');
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      setError('Photo library permission is required to change your avatar');
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.8,
    });
    if (res.canceled || !res.assets[0]) return;
    const a = res.assets[0];
    const file: UploadFileInput = {
      uri: a.uri,
      name: a.fileName ?? 'avatar.jpg',
      type: a.mimeType ?? 'image/jpeg',
    };
    setUploading(true);
    try {
      const { avatar_path } = await usersApi.uploadAvatar(file);
      updateUser({ avatarPath: avatar_path });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Avatar upload failed');
    } finally {
      setUploading(false);
    }
  }

  async function save() {
    setError('');
    setSubmitting(true);
    try {
      const updated = await usersApi.updateMe({
        displayName: displayName.trim() || undefined,
        bio: bio.trim() || undefined,
        email: email.trim(),
        currentPassword: emailChanged ? currentPassword : undefined,
      });
      updateUser(updated);
      navigation.goBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save profile');
      setSubmitting(false);
    }
  }

  return (
    <KeyboardScroll style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.avatarWrap}>
        <Pressable onPress={pickAndUploadAvatar} disabled={busy} style={styles.avatarPress}>
          {avatar ? (
            <Image
              source={{ uri: avatar }}
              style={styles.avatar}
              contentFit="cover"
              cachePolicy="memory-disk"
              recyclingKey={user ? avatarCacheKey(user.id) : undefined}
            />
          ) : (
            <View style={[styles.avatar, styles.avatarFallback]}>
              <Text style={styles.avatarInitial}>{initial}</Text>
            </View>
          )}
          {uploading ? (
            <View style={styles.avatarOverlay}>
              <ActivityIndicator color={t.accent} />
            </View>
          ) : null}
        </Pressable>
        <Text style={styles.changePhoto}>Change photo</Text>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <Text style={styles.label}>Display name</Text>
      <TextInput
        style={styles.input}
        value={displayName}
        onChangeText={setDisplayName}
        placeholder="Your name"
        placeholderTextColor={t.textMuted}
        editable={!busy}
      />

      <Text style={styles.label}>Email</Text>
      <TextInput
        style={styles.input}
        value={email}
        onChangeText={setEmail}
        placeholder="you@example.com"
        placeholderTextColor={t.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        editable={!busy}
      />

      {emailChanged ? (
        <>
          <Text style={styles.label}>Current password (needed to change your email)</Text>
          <TextInput
            style={styles.input}
            value={currentPassword}
            onChangeText={setCurrentPassword}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="password"
            autoComplete="current-password"
            editable={!busy}
          />
        </>
      ) : null}

      <Text style={styles.label}>Bio</Text>
      <TextInput
        style={[styles.input, styles.bio]}
        value={bio}
        onChangeText={setBio}
        placeholder="A short bio"
        placeholderTextColor={t.textMuted}
        multiline
        editable={!busy}
      />

      <Pressable
        style={[styles.primary, busy && styles.primaryDisabled]}
        onPress={save}
        disabled={busy}
      >
        <Text style={styles.primaryText}>{submitting ? 'Saving…' : 'Save'}</Text>
      </Pressable>
    </KeyboardScroll>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceXl, gap: t.spaceSm, paddingBottom: 40 },
  avatarWrap: { alignItems: 'center', marginBottom: 12 },
  avatarPress: { width: 96, height: 96 },
  avatar: { width: 96, height: 96, borderRadius: 48 },
  avatarFallback: {
    backgroundColor: t.surfaceTertiary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInitial: { color: t.textPrimary, fontSize: 40, fontWeight: '600' },
  avatarOverlay: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: t.radFull,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  changePhoto: { color: t.accent, fontSize: 14, marginTop: 8 },
  error: {
    color: t.error,
    fontSize: 14,
    textAlign: 'center',
    backgroundColor: `${t.error}20`,
    padding: t.spaceSm,
    borderRadius: t.radMd,
  },
  label: { color: t.textSecondary, fontSize: 13, marginTop: 8 },
  input: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    fontSize: 16,
  },
  bio: { minHeight: 96, textAlignVertical: 'top' },
  primary: {
    backgroundColor: t.accent,
    paddingVertical: t.spaceLg,
    borderRadius: t.radMd,
    alignItems: 'center',
    marginTop: t.spaceLg,
  },
  primaryDisabled: { opacity: 0.6 },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
}));
