import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ChatProvider, useChatUnread } from '@forge/sdk-react';
import { ChannelInfoScreen } from '../screens/ChannelInfoScreen.tsx';
import { ChannelListScreen } from '../screens/ChannelListScreen.tsx';
import { MessageThreadScreen } from '../screens/MessageThreadScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { ChatStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<ChatStackParamList>();

export function ChatStack() {
  const t = useTheme();
  // Keep the shared unread counts (tab badge, Home card) in step with reads here.
  const { resetCounts, markRead, setActiveChatChannel } = useChatUnread();
  return (
    <ChatProvider
      onUnreadCountsReset={resetCounts}
      onChannelMarkedRead={markRead}
      onActiveChannelChange={setActiveChatChannel}
    >
      <Stack.Navigator
        screenOptions={{
          headerStyle: { backgroundColor: t.surfacePrimary },
          headerTintColor: t.textPrimary,
          headerTitleStyle: { color: t.textPrimary },
          contentStyle: { backgroundColor: t.surfacePrimary },
        }}
      >
        <Stack.Screen
          name="ChannelList"
          component={ChannelListScreen}
          options={{ title: 'Chat' }}
        />
        <Stack.Screen name="MessageThread" component={MessageThreadScreen} />
        <Stack.Screen
          name="ChannelInfo"
          component={ChannelInfoScreen}
          options={{ title: 'Channel info' }}
        />
      </Stack.Navigator>
    </ChatProvider>
  );
}
