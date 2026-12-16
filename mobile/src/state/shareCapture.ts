import { NetworkError, SdkError, safeHttpUrl, type CreateNoteRequest } from '@forge/sdk';

/** The parts of expo-share-intent 5.1.1's ShareIntent this capture reads. */
export interface ShareTextIntent {
  text?: string | null;
  webUrl?: string | null;
  meta?: { title?: string | undefined } | null;
}

/** What the Capture screen shows and saves (F-05). */
export interface CaptureDraft {
  kind: 'note' | 'bookmark';
  title: string;
  /** Shared text (for a link share: whatever text came with the link). */
  body: string;
  /** Bookmark link, else null. */
  url: string | null;
}

const TITLE_MAX = 80;

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? '';
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

// Trailing separators left when the link is cut from "Title - https://…".
const TRAILING_SEPARATORS = /[\s\-–—:|·•]+$/;

/** The http(s) link a text is, or ends with (Chrome puts the page link in the text). */
function trailingUrl(text: string): string | null {
  const m = /(\S+)$/.exec(text);
  return m ? safeHttpUrl(m[1]) : null;
}

function bookmarkDraft(url: string, text: string, metaTitle: string | undefined): CaptureDraft {
  const rest = text.replace(url, '').trim();
  const title = metaTitle?.trim() || firstLine(rest).replace(TRAILING_SEPARATORS, '') || hostOf(url);
  return { kind: 'bookmark', title: title.slice(0, 200), body: rest, url };
}

/**
 * A text or link share as a capture draft, or null when there is nothing to save.
 * AC-19: plain text becomes a note whose body is the text. AC-20: a link becomes a bookmark
 * with the link set and the sending app's page title as the title when it gives one, else
 * the text around the link, else the link's host. Text that is a link, or ends with one,
 * counts as a link share; a link mid-paragraph stays a note.
 */
export function captureFromShare(intent: ShareTextIntent): CaptureDraft | null {
  const text = (intent.text ?? '').trim();
  const url = (intent.webUrl ?? '').trim();
  if (url && /^https?:\/\//i.test(url)) return bookmarkDraft(url, text, intent.meta?.title);
  if (!text) return null;
  const textUrl = trailingUrl(text);
  if (textUrl) return bookmarkDraft(textUrl, text, intent.meta?.title);
  return { kind: 'note', title: firstLine(text), body: text, url: null };
}

/** The create request for a draft: always into the inbox, marked as a share (F-05, D-58). */
export function captureRequest(draft: CaptureDraft, title: string): CreateNoteRequest {
  const finalTitle = title.trim() || draft.title || 'Shared item';
  return {
    title: finalTitle,
    bodyMd: draft.body,
    kind: draft.kind,
    state: 'inbox',
    source: 'share',
    ...(draft.url ? { url: draft.url } : {}),
  };
}

/**
 * What the Capture screen says when Save fails (AC-23). The draft stays on screen either
 * way; only the wording changes. Offline queueing is a non-goal.
 */
export function captureErrorMessage(e: unknown): string {
  if (e instanceof NetworkError || (e instanceof SdkError && e.status === 0)) {
    return "Can't reach your Forge server. Nothing is lost: try Save again when you're connected.";
  }
  if (e instanceof Error && e.message) return `Couldn't save: ${e.message}`;
  return "Couldn't save. Try again.";
}
