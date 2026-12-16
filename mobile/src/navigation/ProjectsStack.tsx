import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ProjectListScreen } from '../screens/ProjectListScreen.tsx';
import { ProjectDetailScreen } from '../screens/ProjectDetailScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { ProjectsStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<ProjectsStackParamList>();

export function ProjectsStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      initialRouteName="ProjectList"
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen name="ProjectList" component={ProjectListScreen} options={{ title: 'Projects' }} />
      <Stack.Screen
        name="ProjectDetail"
        component={ProjectDetailScreen}
        options={{ title: 'Project' }}
      />
    </Stack.Navigator>
  );
}
