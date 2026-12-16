import { useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { navigateToAppTile, navigationRef } from '../navigation/navigationRef.ts';
import { APP_TILES, appTileBadgeCount } from '../navigation/appTiles.ts';
import { openAppTile } from '../navigation/openAppTile.ts';
import { AppTile } from './AppTile.tsx';
import { TodaysBriefCard } from './TodaysBriefCard.tsx';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';

interface HomeHeaderProps {
  messagesUnread: number;
  messagesChannels: number;
  notificationsUnread: number;
  inboxCount: number;
}

function SummaryCard({
  label,
  count,
  hint,
  onPress,
}: {
  label: string;
  count: number;
  hint: string;
  onPress: () => void;
}) {
  const styles = useStyles();
  return (
    <Pressable onPress={onPress} style={styles.card}>
      <View style={styles.cardTextWrap}>
        <Text style={styles.cardLabel}>{label}</Text>
        <Text style={styles.cardHint} numberOfLines={1}>
          {hint}
        </Text>
      </View>
      {count > 0 && (
        <View style={styles.countPill}>
          <Text style={styles.countPillText}>{count > 99 ? '99+' : count}</Text>
        </View>
      )}
    </Pressable>
  );
}

// Start-screen header: greeting + unread summary cards (Messages, Notifications),
// each tapping through to its tab, then the "Your apps" shortcuts (same tiles as the
// Apps sheet).
export function HomeHeader({
  messagesUnread,
  messagesChannels,
  notificationsUnread,
  inboxCount,
}: HomeHeaderProps) {
  const styles = useStyles();
  const goToChat = useCallback(() => {
    if (navigationRef.isReady()) {
      navigationRef.navigate('Tabs', { screen: 'Chat', params: { screen: 'ChannelList' } });
    }
  }, []);

  const goToNotifications = useCallback(() => {
    if (navigationRef.isReady()) {
      navigationRef.navigate('Tabs', {
        screen: 'More',
        // initial:false mounts MoreMenu beneath — gives a back button and lets the
        // More tab's popToTopOnBlur reset to the menu.
        params: { screen: 'Notifications', initial: false },
      });
    }
  }, []);

  // Home shortcut to the Inbox with its count (D-14).
  const goToInbox = useCallback(() => {
    navigateToAppTile({ kind: 'inbox' });
  }, []);

  const goToSearch = useCallback(() => {
    if (navigationRef.isReady()) navigationRef.navigate('Search');
  }, []);

  const channelLabel = `${messagesChannels} channel${messagesChannels === 1 ? '' : 's'}`;
  const messagesHint =
    messagesUnread > 0 ? `${messagesUnread} unread in ${channelLabel}` : 'No unread messages';
  const notificationsHint =
    notificationsUnread > 0 ? `${notificationsUnread} unread` : 'All caught up';

  return (
    <View style={styles.header}>
      <Text style={styles.heading}>Home</Text>
      <Pressable onPress={goToSearch} style={styles.searchBar}>
        <Text style={styles.searchPlaceholder}>Search Forge…</Text>
      </Pressable>
      <TodaysBriefCard />
      <SummaryCard label="Messages" count={messagesUnread} hint={messagesHint} onPress={goToChat} />
      <SummaryCard
        label="Notifications"
        count={notificationsUnread}
        hint={notificationsHint}
        onPress={goToNotifications}
      />
      <SummaryCard
        label="Inbox"
        count={inboxCount}
        hint={inboxCount > 0 ? `${inboxCount} to sort` : 'Inbox is clear'}
        onPress={goToInbox}
      />
      <Text style={styles.sectionTitle}>Your apps</Text>
      {/* A wrapping 4-wide grid like the Apps sheet: the old sideways row hid half its tiles
          past the screen edge with no hint (P3). */}
      <View style={styles.appsGrid}>
        {APP_TILES.map((tile) => (
          <AppTile
            key={tile.id}
            tile={tile}
            onPress={openAppTile}
            badgeCount={appTileBadgeCount(tile, { notifications: notificationsUnread, inbox: inboxCount })}
            style={styles.appTile}
          />
        ))}
      </View>
      <Text style={styles.sectionTitle}>Recent</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  header: { paddingHorizontal: t.spaceLg, paddingTop: 16 },
  heading: { color: t.textPrimary, fontSize: 26, fontWeight: '700', marginBottom: 14 },
  searchBar: {
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    marginBottom: t.spaceMd,
  },
  searchPlaceholder: { color: t.textMuted, fontSize: 15 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    marginBottom: t.spaceMd,
  },
  cardTextWrap: { flex: 1 },
  cardLabel: { color: t.textPrimary, fontSize: 16, fontWeight: '600' },
  cardHint: { color: t.textMuted, fontSize: 13, marginTop: 2 },
  countPill: {
    minWidth: 24,
    height: 24,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceSm,
    backgroundColor: t.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countPillText: { color: t.onAccent, fontSize: 13, fontWeight: '700' },
  appsGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: t.spaceMd, marginBottom: t.spaceSm },
  appTile: { width: '25%' },
  sectionTitle: {
    color: t.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginTop: t.spaceSm,
    marginBottom: t.spaceXs,
  },
}));
