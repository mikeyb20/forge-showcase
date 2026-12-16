import { useCallback } from 'react';
import { Alert, ScrollView, Text, View, type TextStyle } from 'react-native';
import { usersApi, formatBytes } from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';
import { pushAdapter } from '../adapters/pushAdapter.ts';
import { useLogoutWithPush } from '../hooks/useLogoutWithPush.ts';
import { useServerSwitch } from '../config/ServerSwitchContext.tsx';
import { avatarCacheKey } from '../state/cacheKeys.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { Avatar } from '../components/ui/Avatar.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import type { MoreMenuScreenProps, MoreStackParamList } from '../navigation/types.ts';

interface MenuRow {
  label: string;
  subtitle: string;
  /** A screen in this stack. */
  target: keyof MoreStackParamList;
}

interface MenuSection {
  title: string;
  rows: MenuRow[];
}

const SECTIONS: MenuSection[] = [
  {
    title: 'Account',
    rows: [
      { label: 'Edit Profile', subtitle: 'Name, photo, bio, and email', target: 'ProfileEdit' },
      { label: 'Change Password', subtitle: 'Update your password', target: 'ChangePassword' },
      {
        label: 'Two-step login',
        subtitle: 'Authenticator codes, recovery codes, sign out everywhere',
        target: 'TwoStep',
      },
      {
        label: 'Notification Settings',
        subtitle: 'Choose which notifications you receive',
        target: 'NotificationPrefs',
      },
    ],
  },
  {
    title: 'Preferences',
    rows: [
      { label: 'Appearance', subtitle: 'Theme: light, dark, or system', target: 'Appearance' },
    ],
  },
  {
    title: 'Tools',
    rows: [
      { label: 'Assistant', subtitle: 'Ask Forge to find, open or do things', target: 'Assistant' },
      { label: 'Calculator', subtitle: 'Quick calculations', target: 'Calculator' },
      { label: 'To-dos', subtitle: 'Your list: tick off and add', target: 'Todos' },
      { label: 'Library', subtitle: 'Offline reference library: books, search, articles', target: 'Library' },
    ],
  },
  {
    title: 'Notifications',
    rows: [
      {
        label: 'Notifications',
        subtitle: "Alerts and messages you've received",
        target: 'Notifications',
      },
    ],
  },
  {
    title: 'About',
    rows: [{ label: 'About Forge', subtitle: 'What this demo shows', target: 'About' }],
  },
];

function ProfileHeader() {
  const { user } = useAuth();
  const styles = useStyles();
  if (!user) return null;
  const name = user.displayName ?? user.username;
  return (
    <View style={styles.header}>
      <Avatar uri={usersApi.avatarUrl(user)} name={name} size={88} cacheKey={avatarCacheKey(user.id)} />
      <Text style={styles.name} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.username} numberOfLines={1}>
        @{user.username}
      </Text>
      <Text style={styles.storage}>
        {formatBytes(user.storageUsedBytes)} of {formatBytes(user.storageQuotaBytes)} used
      </Text>
    </View>
  );
}

export function MoreMenuScreen({ navigation }: MoreMenuScreenProps) {
  const styles = useStyles();
  const logoutWithPush = useLogoutWithPush(pushAdapter);
  const server = useServerSwitch();
  const onChangeServer = useCallback(() => {
    if (!server) return;
    Alert.alert(
      'Change server?',
      `You'll be signed out of ${server.baseUrl} and can connect to a new address.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Change server',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              await logoutWithPush();
              await server.changeServer();
            })();
          },
        },
      ],
    );
  }, [logoutWithPush, server]);
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <ProfileHeader />
      {SECTIONS.map((section) => (
        <View key={section.title} style={styles.section}>
          <Text style={styles.sectionTitle}>{section.title}</Text>
          <Card style={styles.card}>
            {section.rows.map((row) => (
              <ListRow
                key={row.label}
                title={row.label}
                subtitle={row.subtitle}
                onPress={() => navigation.navigate(row.target)}
              />
            ))}
          </Card>
        </View>
      ))}
      {server ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Server</Text>
          <Card style={styles.card}>
            <ListRow title="Change server" subtitle={server.baseUrl} onPress={onChangeServer} />
          </Card>
        </View>
      ) : null}
      <View style={styles.signOut}>
        <Button variant="danger" label="Sign out" onPress={logoutWithPush} fullWidth />
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { paddingBottom: 32 },
  header: { alignItems: 'center', paddingVertical: 28, paddingHorizontal: 16 },
  name: {
    color: t.textPrimary,
    fontSize: t.fontSizeXl,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    marginTop: t.spaceMd,
  },
  username: { color: t.textSecondary, fontSize: t.fontSizeSm, marginTop: 2 },
  storage: { color: t.textMuted, fontSize: t.fontSizeXs, marginTop: 8 },
  section: { marginTop: 24 },
  sectionTitle: {
    color: t.textSecondary,
    fontSize: t.fontSizeXs,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    paddingHorizontal: t.spaceLg,
    paddingBottom: t.spaceSm,
  },
  card: { marginHorizontal: t.spaceLg, padding: 0, overflow: 'hidden' },
  signOut: { marginTop: t.space2xl, marginHorizontal: 16 },
}));
