import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { PhotoGalleryScreen } from '../screens/PhotoGalleryScreen.tsx';
import { PhotoDetailScreen } from '../screens/PhotoDetailScreen.tsx';
import { PhotosHomeScreen } from '../screens/PhotosHomeScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { PhotosStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<PhotosStackParamList>();

export function PhotosStack() {
  const t = useTheme();
  return (
    <Stack.Navigator
      initialRouteName="PhotoGallery"
      screenOptions={{
        headerStyle: { backgroundColor: t.surfacePrimary },
        headerTintColor: t.textPrimary,
        headerTitleStyle: { color: t.textPrimary },
        contentStyle: { backgroundColor: t.surfacePrimary },
      }}
    >
      <Stack.Screen name="PhotoGallery" component={PhotoGalleryScreen} options={{ title: 'Photos' }} />
      <Stack.Screen name="PhotoDetail" component={PhotoDetailScreen} options={{ title: '' }} />
      <Stack.Screen name="PhotosHome" component={PhotosHomeScreen} options={{ title: 'Add Photos' }} />
    </Stack.Navigator>
  );
}
