import { useEffect, useState } from 'react';
import { projectsApi, type Project } from '@forge/sdk';
import { useAuth } from './useAuth.ts';

/** The caller's own projects, for the note project picker and filter (a note links only to its owner's). */
export function useMyProjects(): Project[] {
  const { user } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  useEffect(() => {
    if (!user) return;
    let live = true;
    projectsApi
      .list({ owner_id: user.id, limit: 100 })
      .then((r) => live && setProjects(r.projects))
      .catch(() => undefined); // pickers show "No project" only
    return () => {
      live = false;
    };
  }, [user]);
  return projects;
}
