import { SdkError } from '@forge/sdk';

/** What to say when a playlist won't open (fix 65). */
export function playlistErrorText(e: unknown): { title: string; description: string } {
  const status = e instanceof SdkError ? e.status : 0;
  if (status === 403) {
    return {
      title: "You can't open this playlist",
      description: 'It belongs to someone else and is not shared.',
    };
  }
  if (status === 404) {
    return { title: 'Playlist not found', description: 'It may have been deleted.' };
  }
  return {
    title: "Couldn't load this playlist",
    description: e instanceof Error && e.message ? e.message : 'The server did not answer.',
  };
}
