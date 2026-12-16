import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { CalendarAgendaScreen } from '../screens/CalendarAgendaScreen.tsx';
import { EventDetailScreen } from '../screens/EventDetailScreen.tsx';
import { EventEditScreen } from '../screens/EventEditScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { CalendarStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<CalendarStackParamList>();

export function CalendarStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      initialRouteName="CalendarAgenda"
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen
        name="CalendarAgenda"
        component={CalendarAgendaScreen}
        options={{ title: 'Calendar' }}
      />
      <Stack.Screen name="EventDetail" component={EventDetailScreen} options={{ title: 'Event' }} />
      <Stack.Screen name="EventEdit" component={EventEditScreen} options={{ title: 'Event' }} />
    </Stack.Navigator>
  );
}
