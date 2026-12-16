import AsyncStorage from '@react-native-async-storage/async-storage';

/** AsyncStorage key of the server origin this phone talks to (set at onboarding). */
export const BASE_URL_KEY = 'forge.baseUrl';

export function loadBaseUrl(): Promise<string | null> {
  return AsyncStorage.getItem(BASE_URL_KEY);
}

export function saveBaseUrl(origin: string): Promise<void> {
  return AsyncStorage.setItem(BASE_URL_KEY, origin);
}

export function clearBaseUrl(): Promise<void> {
  return AsyncStorage.removeItem(BASE_URL_KEY);
}
