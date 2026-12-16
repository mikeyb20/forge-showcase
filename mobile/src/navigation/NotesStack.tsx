import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { NoteListScreen } from '../screens/NoteListScreen.tsx';
import { NoteDetailScreen } from '../screens/NoteDetailScreen.tsx';
import { NoteEditScreen } from '../screens/NoteEditScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { NotesStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<NotesStackParamList>();

export function NotesStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      initialRouteName="NoteList"
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen name="NoteList" component={NoteListScreen} options={{ title: 'Notes' }} />
      <Stack.Screen name="Inbox" component={NoteListScreen} options={{ title: 'Inbox' }} />
      <Stack.Screen name="NoteDetail" component={NoteDetailScreen} options={{ title: 'Note' }} />
      <Stack.Screen name="NoteEdit" component={NoteEditScreen} />
    </Stack.Navigator>
  );
}
