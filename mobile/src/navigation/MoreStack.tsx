import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { MoreMenuScreen } from '../screens/MoreMenuScreen.tsx';
import { ProfileEditScreen } from '../screens/ProfileEditScreen.tsx';
import { ChangePasswordScreen } from '../screens/ChangePasswordScreen.tsx';
import { TwoStepScreen } from '../screens/TwoStepScreen.tsx';
import { NotificationPrefsScreen } from '../screens/NotificationPrefsScreen.tsx';
import { NotificationsScreen } from '../screens/NotificationsScreen.tsx';
import { AppearanceScreen } from '../screens/AppearanceScreen.tsx';
import { CalculatorScreen } from '../screens/CalculatorScreen.tsx';
import { AboutScreen } from '../screens/AboutScreen.tsx';
import { AssistantScreen } from '../screens/AssistantScreen.tsx';
import { TodoListScreen } from '../screens/TodoListScreen.tsx';
import { LibraryStack } from './LibraryStack.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { MoreStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<MoreStackParamList>();

export function MoreStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      initialRouteName="MoreMenu"
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen name="MoreMenu" component={MoreMenuScreen} options={{ title: 'Settings' }} />
      <Stack.Screen name="ProfileEdit" component={ProfileEditScreen} options={{ title: 'Edit Profile' }} />
      <Stack.Screen
        name="ChangePassword"
        component={ChangePasswordScreen}
        options={{ title: 'Change Password' }}
      />
      <Stack.Screen name="TwoStep" component={TwoStepScreen} options={{ title: 'Two-step login' }} />
      <Stack.Screen
        name="NotificationPrefs"
        component={NotificationPrefsScreen}
        options={{ title: 'Notification Settings' }}
      />
      <Stack.Screen name="Notifications" component={NotificationsScreen} />
      <Stack.Screen name="Appearance" component={AppearanceScreen} options={{ title: 'Appearance' }} />
      <Stack.Screen name="Calculator" component={CalculatorScreen} options={{ title: 'Calculator' }} />
      <Stack.Screen name="About" component={AboutScreen} options={{ title: 'About' }} />
      <Stack.Screen name="Assistant" component={AssistantScreen} options={{ title: 'Assistant' }} />
      <Stack.Screen name="Todos" component={TodoListScreen} options={{ title: 'To-dos' }} />
      {/* More > Tools > Library (AC-265): its own stack, with its own headers. */}
      <Stack.Screen name="Library" component={LibraryStack} options={{ headerShown: false }} />
    </Stack.Navigator>
  );
}
