import { ExternalLink } from 'lucide-react';

interface LiveDemoProps {
  demoUrl: string;
}

export function LiveDemo({ demoUrl }: LiveDemoProps) {
  return (
    <div className="flex flex-col h-full">
      {/* Header bar */}
      <div className="flex items-center justify-between px-3 py-2 bg-surface-tertiary border-b border-border-default rounded-t-lg">
        <span className="text-xs text-text-muted truncate max-w-[80%]">{demoUrl}</span>
        <a
          href={demoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-xs text-accent hover:text-accent/80 transition-colors inline-flex items-center gap-1"
        >
          Open <ExternalLink size={12} />
        </a>
      </div>

      {/* Iframe */}
      <iframe
        src={demoUrl}
        sandbox="allow-scripts allow-same-origin"
        className="flex-1 w-full min-h-[400px] border border-border-default border-t-0 rounded-b-lg bg-white"
        title="Live Demo"
      />
    </div>
  );
}
