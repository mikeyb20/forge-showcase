import { assistantModelLine } from '@forge/sdk';
import type { AssistantEntry } from '@forge/sdk-react';

/**
 * The small muted line under an assistant answer on the phone: which model wrote it
 * ("Claude Opus 5.5", "Qwen3-4B (local) · fallback"). Null for the user's own entries,
 * errors, and replies from a server that doesn't say.
 */
export function assistantEntryModel(entry: AssistantEntry): string | null {
  if (entry.role !== 'assistant' || entry.error || !entry.reply) return null;
  return assistantModelLine(entry.reply);
}
