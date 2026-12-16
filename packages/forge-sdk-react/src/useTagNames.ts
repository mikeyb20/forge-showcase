import { useCallback, useEffect, useState } from 'react';
import { tagsApi } from '@forge/sdk';

/**
 * The caller's tag names, A to Z, for tag pickers and filters (AC-10, AC-11). A failed
 * fetch leaves the list empty, so pickers still take typed names. `reload` refreshes
 * after a save adds a new tag.
 */
export function useTagNames(): { names: string[]; reload: () => void } {
  const [names, setNames] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    tagsApi
      .names()
      .then((n) => live && setNames(n))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { names, reload };
}
