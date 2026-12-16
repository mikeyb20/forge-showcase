import { useCallback, useContext, useEffect, useState } from 'react';
import { View } from 'react-native';
import {
  BottomTabBar,
  BottomTabBarHeightCallbackContext,
  createBottomTabNavigator,
} from '@react-navigation/bottom-tabs';
import type { BottomTabBarProps, BottomTabNavigationOptions } from '@react-navigation/bottom-tabs';
import { StackActions } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { ChatStack } from './ChatStack.tsx';
import { FilesStack } from './FilesStack.tsx';
import { MoreStack } from './MoreStack.tsx';
import { MusicStack } from './MusicStack.tsx';
import { NotesStack } from './NotesStack.tsx';
import { PhotosStack } from './PhotosStack.tsx';
import { CalendarStack } from './CalendarStack.tsx';
import { ProjectsStack } from './ProjectsStack.tsx';
import { openAppTile } from './openAppTile.ts';
import { tabBarActiveIndex } from './tabRoutes.ts';
import { useTabBarHidden } from './tabBarVisibility.ts';
import { tabChromeHeight } from '../state/keyboardPad.ts';
import type { AppTile } from './appTiles.ts';
import type { RootTabParamList } from './types.ts';
import { HomeScreen } from '../screens/HomeScreen.tsx';
import { MiniPlayer } from '../components/MiniPlayer.tsx';
import { AppsSheet } from '../components/AppsSheet.tsx';
import { useChatUnread } from '@forge/sdk-react';
import { useUnreadCount } from '../hooks/useUnreadCount.ts';
import { useInboxCount } from '../hooks/useInboxCount.ts';
import { useTheme } from '../theme/useTheme.ts';

const Tab = createBottomTabNavigator<RootTabParamList>();

type IconName = keyof typeof Ionicons.glyphMap;

/** [focused, unfocused] icon pair per tab route. */
const TAB_ICONS: Record<keyof RootTabParamList, [IconName, IconName]> = {
  Home: ['home', 'home-outline'],
  Files: ['folder', 'folder-outline'],
  Music: ['musical-notes', 'musical-notes-outline'],
  Chat: ['chatbubbles', 'chatbubbles-outline'],
  Apps: ['apps', 'apps-outline'],
  Notes: ['document-text', 'document-text-outline'],
  Photos: ['images', 'images-outline'],
  Calendar: ['calendar', 'calendar-outline'],
  Projects: ['briefcase', 'briefcase-outline'],
  More: ['ellipsis-horizontal-circle', 'ellipsis-horizontal-circle-outline'],
};

// Registered as a tab route but left out of the bar: no button, no item slot. The
// route still mounts its stack, so deep links and navigate('Tabs', { screen }) work.
const HIDDEN: BottomTabNavigationOptions = {
  tabBarButton: () => null,
  tabBarItemStyle: { display: 'none' },
};

// The Apps tab only opens the AppsSheet (tabPress is prevented), so this never shows.
function AppsPlaceholder() {
  return null;
}

// The MiniPlayer composes into the tab bar so react-navigation owns its layout and
// safe-area insets — a floating slot rendered it behind the Android system nav.
// A hidden route has no button of its own, so the bar draws Apps as active while one is
// focused (only the bar's copy of the state is changed; navigation state is untouched).
// E17: screens read the tab bar height (BottomTabBarHeightContext) to know how much of the
// keyboard the bar already hides. The mini player sits on top of the bar, so the height
// reported up is bar + mini player, not the bar alone.
function TabBarWithMiniPlayer(props: BottomTabBarProps) {
  const { state } = props;
  // A screen that needs the whole screen (the landscape graph, E15) hides the bar and the
  // MiniPlayer with it; it then reports no height, so keyboard padding (E17) isn't cut short.
  const hidden = useTabBarHidden();
  const reportHeight = useContext(BottomTabBarHeightCallbackContext);
  const [barHeight, setBarHeight] = useState<number | null>(null);
  const [miniHeight, setMiniHeight] = useState(0);
  useEffect(() => {
    if (hidden) reportHeight?.(0);
    else if (barHeight !== null) reportHeight?.(tabChromeHeight(barHeight, miniHeight));
  }, [hidden, barHeight, miniHeight, reportHeight]);
  if (hidden) return null;
  const activeIndex = tabBarActiveIndex(
    state.routes.map((r) => r.name),
    state.index,
  );
  return (
    <>
      <View onLayout={(e) => setMiniHeight(e.nativeEvent.layout.height)}>
        <MiniPlayer />
      </View>
      <BottomTabBarHeightCallbackContext.Provider value={setBarHeight}>
        <BottomTabBar
          {...props}
          state={activeIndex === state.index ? state : { ...state, index: activeIndex }}
        />
      </BottomTabBarHeightCallbackContext.Provider>
    </>
  );
}

// React Navigation calls `tabBar` as a plain function; render a component so its hooks are its own.
function renderTabBar(props: BottomTabBarProps) {
  return <TabBarWithMiniPlayer {...props} />;
}

export function BottomTabs() {
  const t = useTheme();
  const unread = useUnreadCount();
  // Chat badge = unread chat messages (same source as the Home Messages card);
  // the notification count belongs to the Notifications tile.
  const { totalUnread: chatUnread } = useChatUnread();
  const { count: inboxCount, refresh: refreshInbox } = useInboxCount();
  const [appsOpen, setAppsOpen] = useState(false);
  const closeApps = useCallback(() => setAppsOpen(false), []);
  const onSelectApp = useCallback((tile: AppTile) => {
    setAppsOpen(false);
    openAppTile(tile);
  }, []);
  return (
    <>
      <Tab.Navigator
        tabBar={renderTabBar}
        screenOptions={({ route }) => ({
          headerShown: false,
          tabBarIcon: ({ focused, color, size }) => (
            <Ionicons name={TAB_ICONS[route.name][focused ? 0 : 1]} size={size} color={color} />
          ),
          tabBarActiveTintColor: t.accent,
          tabBarInactiveTintColor: t.textMuted,
          tabBarStyle: {
            backgroundColor: t.surfacePrimary,
            borderTopColor: t.borderSubtle,
          },
        })}
      >
        <Tab.Screen name="Home" component={HomeScreen} />
        <Tab.Screen name="Files" component={FilesStack} />
        <Tab.Screen name="Music" component={MusicStack} />
        <Tab.Screen
          name="Chat"
          component={ChatStack}
          options={chatUnread > 0 ? { tabBarBadge: chatUnread } : undefined}
        />
        <Tab.Screen
          name="Apps"
          component={AppsPlaceholder}
          listeners={{
            tabPress: (e) => {
              e.preventDefault();
              void refreshInbox(); // Inbox tile badge is current each time the sheet opens
              setAppsOpen(true);
            },
          }}
        />
        {/* Hidden routes (see tabRoutes.ts HIDDEN_TABS): reached from the Apps sheet. */}
        <Tab.Screen name="Notes" component={NotesStack} options={HIDDEN} />
        <Tab.Screen name="Photos" component={PhotosStack} options={HIDDEN} />
        <Tab.Screen name="Calendar" component={CalendarStack} options={HIDDEN} />
        <Tab.Screen name="Projects" component={ProjectsStack} options={HIDDEN} />
        {/* More is a hub menu: deep-links route through it (e.g. Home's notification card →
            More/Notifications) and the parked stack made the tab open on the wrong screen.
            Pop its nested stack to the menu whenever the tab is left (explicit dispatch —
            popToTopOnBlur alone did not reset it on-device). */}
        <Tab.Screen
          name="More"
          component={MoreStack}
          options={{ ...HIDDEN, popToTopOnBlur: true }}
          listeners={({ navigation, route }) => ({
            blur: () => {
              const nested = (route as { state?: { key?: string; index?: number } }).state;
              if (nested?.key && (nested.index ?? 0) > 0) {
                navigation.dispatch({ ...StackActions.popToTop(), target: nested.key });
              }
            },
          })}
        />
      </Tab.Navigator>
      <AppsSheet
        visible={appsOpen}
        onClose={closeApps}
        onSelect={onSelectApp}
        notificationsUnread={unread}
        inboxCount={inboxCount}
      />
    </>
  );
}
