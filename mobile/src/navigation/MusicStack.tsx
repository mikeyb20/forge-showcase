import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { AllTracksScreen } from '../screens/AllTracksScreen.tsx';
import { PlaylistDetailScreen } from '../screens/PlaylistDetailScreen.tsx';
import { PlaylistListScreen } from '../screens/PlaylistListScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { MusicStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<MusicStackParamList>();

export function MusicStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen
        name="PlaylistList"
        component={PlaylistListScreen}
        options={{ title: 'Music' }}
      />
      <Stack.Screen name="PlaylistDetail" component={PlaylistDetailScreen} />
      <Stack.Screen
        name="AllTracks"
        component={AllTracksScreen}
        options={{ title: 'All tracks' }}
      />
    </Stack.Navigator>
  );
}
