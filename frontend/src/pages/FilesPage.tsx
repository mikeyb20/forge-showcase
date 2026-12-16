import { useParams } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell.tsx';
import { FileBrowser } from '../components/files/FileBrowser.tsx';

export function FilesPage() {
  const { folderId: folderIdParam } = useParams<{ folderId?: string }>();
  const folderId = folderIdParam ? parseInt(folderIdParam, 10) : undefined;

  return (
    <AppShell>
      <div className="p-6 max-w-5xl mx-auto">
        <FileBrowser key={folderId} folderId={folderId != null && !isNaN(folderId) ? folderId : undefined} />
      </div>
    </AppShell>
  );
}
