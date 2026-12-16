import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { LibraryCatalogProvider } from '../components/library/LibraryCatalog.tsx';
import { LibraryHomeScreen } from '../screens/LibraryHomeScreen.tsx';
import { LibraryBookScreen } from '../screens/LibraryBookScreen.tsx';
import { LibraryArticleScreen } from '../screens/LibraryArticleScreen.tsx';
import { useTheme } from '../theme/useTheme.ts';
import type { LibraryStackParamList } from './types.ts';

const Stack = createNativeStackNavigator<LibraryStackParamList>();

/**
 * The in-app Library (F-40, M-45): books and search, a book's page, and articles in an
 * in-app web view. Nested in the More stack, so Back from the books returns to Settings
 * and Back from an article returns to the results it was opened from (AC-266).
 */
export function LibraryStack() {
  const t = useTheme();
  return (
    <LibraryCatalogProvider>
      <Stack.Navigator
        initialRouteName="LibraryHome"
        screenOptions={{
          headerStyle: { backgroundColor: t.surfacePrimary },
          headerTintColor: t.textPrimary,
          headerTitleStyle: { color: t.textPrimary },
          contentStyle: { backgroundColor: t.surfacePrimary },
        }}
      >
        <Stack.Screen name="LibraryHome" component={LibraryHomeScreen} options={{ title: 'Library' }} />
        <Stack.Screen name="LibraryBook" component={LibraryBookScreen} options={{ title: 'Book' }} />
        <Stack.Screen name="LibraryArticle" component={LibraryArticleScreen} options={{ title: '' }} />
      </Stack.Navigator>
    </LibraryCatalogProvider>
  );
}
