import { ExternalLink } from 'lucide-react';
import type { Project } from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { PageHeader } from '../ui/PageHeader.tsx';
import { SHOWCASE, SHOWCASE_HEADLINE, SHOWCASE_INTRO, type ShowcaseProject } from './showcaseData.ts';
import { matchShowcaseProject } from './showcaseMatch.ts';

interface ShowcaseProps {
  /** Projects loaded on the page, to link a card to its Forge project when there is one. */
  projects: Project[];
  onOpen: (id: number) => void;
  /** Admins see what a card is missing (its project not added, or not public). */
  isAdmin?: boolean;
}

/**
 * The job-application showcase (2026-12-13): shown on the Projects page while no project is
 * open. Every card has the same parts in the same order, so a reader can skim all three, and
 * leads to the project's page in Forge, which shows what is in the (private) repo.
 */
export function Showcase({ projects, onOpen, isAdmin = false }: ShowcaseProps) {
  return (
    <div className="flex-1 overflow-y-auto px-4 py-4 md:px-6" data-testid="showcase">
      <PageHeader title={SHOWCASE_HEADLINE} purpose={SHOWCASE_INTRO} />
      <div className="grid gap-4 xl:grid-cols-3">
        {SHOWCASE.map((item) => (
          <ShowcaseCard
            key={item.slug}
            item={item}
            project={matchShowcaseProject(projects, item.repo)}
            onOpen={onOpen}
            isAdmin={isAdmin}
          />
        ))}
      </div>
    </div>
  );
}

function Section({ title, items }: { title: string; items: string[] }) {
  return (
    <section className="mt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">{title}</h3>
      <ul className="mt-1 list-disc space-y-1 pl-4 text-sm text-text-secondary">
        {items.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The card's way in is its project page (README, screenshots, demo) in Forge, so tell the admin
 * when visitors can't reach it: not added yet, or added but private (Add from GitHub adds private).
 */
function AdminHint({ item, project }: { item: ShowcaseProject; project: Project | undefined }) {
  const text = !project
    ? `Add ${item.repo} from GitHub so this card opens its project page.`
    : !project.is_public
      ? 'Only you can open this project. Make it public so visitors can.'
      : null;
  if (!text) return null;
  return (
    <p className="mt-2 text-xs text-warning" role="note">
      {text}
    </p>
  );
}

function ShowcaseCard({
  item,
  project,
  onOpen,
  isAdmin,
}: {
  item: ShowcaseProject;
  project: Project | undefined;
  onOpen: (id: number) => void;
  isAdmin: boolean;
}) {
  const headingId = `showcase-${item.slug}`;
  return (
    <Card className="flex flex-col" aria-labelledby={headingId} role="article">
      <h2 id={headingId} className="text-lg font-semibold text-text-primary">
        {item.title}
      </h2>
      <p className="mt-0.5 text-sm text-text-secondary">{item.pitch}</p>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {project && (
          <button
            type="button"
            onClick={() => onOpen(project.id)}
            className="font-medium text-accent hover:underline"
          >
            See the project
          </button>
        )}
        {item.links.map((l) => (
          <a
            key={l.href}
            href={l.href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-accent hover:underline"
          >
            {l.label}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        ))}
      </div>
      {isAdmin && <AdminHint item={item} project={project} />}

      {item.media && (
        <img
          src={item.media.src}
          alt={item.media.alt}
          loading="lazy"
          className="mt-3 w-full rounded-md border border-border-subtle"
        />
      )}

      <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Stack">
        {item.stack.map((s) => (
          <li
            key={s}
            className="rounded-full border border-border-default bg-surface-tertiary px-2 py-0.5 text-xs text-text-secondary"
          >
            {s}
          </li>
        ))}
      </ul>

      <Section title="What it shows" items={item.shows} />
      <Section title="Hard problems" items={item.hard} />
      <Section title="Proof" items={item.proof} />

    </Card>
  );
}
