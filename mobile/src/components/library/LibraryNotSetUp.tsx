import { EmptyState } from '../ui/EmptyState.tsx';
import { Button } from '../ui/Button.tsx';

/** AC-262 on the phone: kiwix-serve doesn't answer at /kiwix/ on this server. */
export function LibraryNotSetUp({ oldPath, onRetry }: { oldPath: boolean; onRetry: () => void }) {
  return (
    <EmptyState
      title="Library is not set up"
      description={
        oldPath
          ? 'The offline library still answers at /library/ on the server. Move it to /kiwix/ as docs/offline.md says, then try again.'
          : 'The offline library (kiwix-serve) does not answer at /kiwix/ on this server. docs/offline.md says how to set it up.'
      }
      action={<Button label="Try again" onPress={onRetry} />}
    />
  );
}
