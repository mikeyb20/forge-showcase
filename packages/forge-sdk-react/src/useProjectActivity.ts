import { useEffect, useState } from 'react';
import { errorMessage, projectsApi, type ProjectActivity } from '@forge/sdk';

export interface ProjectActivityState {
  activity: ProjectActivity | null;
  loading: boolean;
  error: string | null;
}

/**
 * A project's "Where it's at" (fix-list item 42): recent commits and the automation
 * note. The server answers only the project's owner, so pass enabled = "signed in as
 * the owner, and the project has a GitHub link" to skip the request otherwise.
 */
export function useProjectActivity(projectId: number, enabled: boolean): ProjectActivityState {
  const [activity, setActivity] = useState<ProjectActivity | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActivity(null);
    setError(null);
    if (!enabled) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    (async () => {
      try {
        const a = await projectsApi.getActivity(projectId);
        if (live) setActivity(a);
      } catch (e) {
        if (live) setError(errorMessage(e, 'Could not load recent activity'));
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId, enabled]);

  return { activity, loading, error };
}
