import { ChevronRight, Home } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Breadcrumb } from '@forge/sdk';

interface BreadcrumbNavProps {
  breadcrumbs: Breadcrumb[];
}

export function BreadcrumbNav({ breadcrumbs }: BreadcrumbNavProps) {
  return (
    <nav className="flex items-center gap-1 text-sm text-text-muted overflow-x-auto">
      <Link
        to="/files"
        className="flex items-center gap-1 hover:text-accent transition-colors shrink-0"
      >
        <Home size={14} />
        <span>Files</span>
      </Link>
      {breadcrumbs.map((crumb) => (
        <span key={crumb.id} className="flex items-center gap-1 shrink-0">
          <ChevronRight size={14} className="text-text-muted/50" />
          <Link
            to={`/files/${crumb.id}`}
            className="hover:text-accent transition-colors"
          >
            {crumb.name}
          </Link>
        </span>
      ))}
    </nav>
  );
}
