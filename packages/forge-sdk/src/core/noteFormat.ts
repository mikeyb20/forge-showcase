/** One-line plaintext preview of a markdown body: collapse all whitespace runs to single
 *  spaces, trim, and truncate to `max` chars with a trailing ellipsis. Pure; '' → ''. */
export function notePreview(bodyMd: string, max = 100): string {
  const oneLine = bodyMd.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= max) return oneLine;
  return oneLine.slice(0, max - 1).trimEnd() + '…';
}

/** Strip common markdown syntax so list-row snippets read as plain prose
 *  (notePreview only collapses whitespace; raw `##`/`**` would leak into
 *  rows). Pure; not a full parser — covers the heading, list, emphasis, code,
 *  link, and blockquote tokens notes actually use. Pair with notePreview:
 *  `notePreview(stripMarkdownSyntax(md), 80)`. */
export function stripMarkdownSyntax(md: string): string {
  return (
    md
      // fenced code blocks: keep inner content, drop the fences
      .replace(/```[^\n]*\n?/g, '')
      // headings + blockquotes at line starts
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*>[ \t]?/gm, '')
      // list markers (-, *, +, 1.)
      .replace(/^[ \t]*([-*+]|\d+\.)[ \t]+/gm, '')
      // links/images: keep the label
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      // emphasis + inline code markers. `*` works inside words; `_` only at word edges
      // (CommonMark), so names like `foss.cooking_en_all_2026-11` keep their underscores.
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/(^|\W)__(?=\S)(.+?)__(?!\w)/gm, '$1$2')
      .replace(/\*(.*?)\*/g, '$1')
      .replace(/(^|\W)_(?=\S)(.+?)_(?!\w)/gm, '$1$2')
      .replace(/`([^`]*)`/g, '$1')
  );
}
