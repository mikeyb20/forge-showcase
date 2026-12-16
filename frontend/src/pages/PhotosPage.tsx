import { AppShell } from '../components/layout/AppShell.tsx';
import { PhotoGallery } from '../components/photos/PhotoGallery.tsx';

export function PhotosPage() {
  return (
    <AppShell>
      <PhotoGallery />
    </AppShell>
  );
}
