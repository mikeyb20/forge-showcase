import type { ComponentPropsWithoutRef } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { safeHttpUrl } from '@forge/sdk';

interface MarkdownProps {
  children: string;
  /** Reading layout for reports and long notes (F-16, AC-139): .md-reading. */
  reading?: boolean;
  /** Tighter spacing for chat bubbles: .md-compact. */
  compact?: boolean;
  className?: string;
}

// Absolute http(s) links leave Forge in a new tab (AC-53); relative ones stay.
function MarkdownLink({ href, children, ...rest }: ComponentPropsWithoutRef<'a'>) {
  const external = safeHttpUrl(href) !== null;
  return (
    <a
      href={href}
      {...rest}
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
    >
      {children}
    </a>
  );
}

// Tables scroll sideways inside the page instead of widening it (AC-139).
function MarkdownTable(props: ComponentPropsWithoutRef<'table'>) {
  return (
    <div className="md-table-wrap">
      <table {...props} />
    </div>
  );
}

const COMPONENTS = { a: MarkdownLink, table: MarkdownTable };

/**
 * The one Markdown renderer for the web app (AC-140): react-markdown with
 * rehype-sanitize, styled by the shared `.md` rules in index.css. Raw HTML
 * and scripts are dropped or escaped (AC-54).
 */
export function Markdown({ children, reading, compact, className }: MarkdownProps) {
  const classes = ['md', reading ? 'md-reading' : '', compact ? 'md-compact' : '', className ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <div className={classes}>
      <ReactMarkdown rehypePlugins={[rehypeSanitize]} components={COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
