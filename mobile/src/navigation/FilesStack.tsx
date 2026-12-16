import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { FileDetailScreen } from '../screens/FileDetailScreen.tsx';
import { FolderBrowserScreen } from '../screens/FolderBrowserScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { FilesStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<FilesStackParamList>();

export function FilesStack() {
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
        name="FolderBrowser"
        component={FolderBrowserScreen}
        initialParams={{ folderId: null }}
        options={{ title: 'Files' }}
      />
      <Stack.Screen name="FileDetail" component={FileDetailScreen} />
    </Stack.Navigator>
  );
}
