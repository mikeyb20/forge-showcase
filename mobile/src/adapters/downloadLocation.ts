import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

// Persisted Storage Access Framework directory the user picked for downloads
// (typically the Downloads folder). Chosen once via the system picker, then
// reused so subsequent downloads save silently.
const DIR_KEY = 'download_dir_uri';
const SAF = FileSystem.StorageAccessFramework;

// Returns the saved SAF directory URI, prompting the system folder picker the
// first time. Returns null if the user cancels.
export async function getSaveDirectory(): Promise<string | null> {
  const saved = await AsyncStorage.getItem(DIR_KEY);
  if (saved) return saved;

  const perm = await SAF.requestDirectoryPermissionsAsync();
  if (!perm.granted) return null;
  await AsyncStorage.setItem(DIR_KEY, perm.directoryUri);
  return perm.directoryUri;
}

// Drops the remembered directory so the next download re-prompts (used when a
// write fails because the grant was revoked or the folder was removed).
export async function forgetSaveDirectory(): Promise<void> {
  await AsyncStorage.removeItem(DIR_KEY);
}

// Copies a downloaded temp file into the SAF directory and returns the created
// content URI. SAF only accepts string writes, so this base64-round-trips the
// bytes (held in memory — see plan's large-file note). Throws on failure.
export async function saveToDirectory(
  dirUri: string,
  fileName: string,
  mimeType: string,
  tempUri: string,
): Promise<string> {
  const type = mimeType || 'application/octet-stream';
  const destUri = await SAF.createFileAsync(dirUri, fileName, type);
  const b64 = await FileSystem.readAsStringAsync(tempUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  await SAF.writeAsStringAsync(destUri, b64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return destUri;
}
