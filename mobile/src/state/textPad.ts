const PAD = '\u00a0';

/**
 * Pads a short control label against Android's bold-text accessibility setting
 * (`font_weight_adjustment`): RN/Fabric measures Text at the unadjusted weight,
 * so the bolder render overflows its own layout box and the trailing characters
 * are clipped ("Cancel" -> "Cance"). Trailing no-break spaces reserve extra
 * glyph slots so the real last character never sits on the clip boundary.
 *
 * NOTE: trailing whitespace (incl. NBSP) does NOT widen a Text's measured line on
 * Android, so this only nudges very short labels. For text that can approach its
 * container width (chat message bodies), use `clipPadRight` instead, which adds
 * real layout padding that the measurement honours.
 */
export function padForClip(label: string): string {
  if (label.length === 0) return label;
  const pads = 1 + Math.floor(label.length / 10);
  return label + PAD.repeat(pads);
}

/**
 * Right padding (px) to reserve on a `<Text>` so the bolder render under Android's
 * bold-text accessibility setting (`font_weight_adjustment`) doesn't overflow its
 * normal-weight-measured box and get clipped by a rounded parent. The bold overflow
 * grows with the rendered line width (~length), so scale with character count and
 * cap it so long, already-wrapping messages don't gain a huge right gutter.
 * Unlike `padForClip`'s trailing NBSP, real `paddingRight` is included in the
 * Text's measured width, so the trailing word stays inside the clip boundary.
 */
export function clipPadRight(text: string): number {
  if (text.length === 0) return 0;
  // Reserve right space ∝ length. A larger reservation is strictly safer: it either
  // fits the bold overflow on one line, or pushes the trailing word to a fresh line
  // (wrapped lines render fine — the clip only hits a single line's tail). Floor 20
  // covers very short words; cap 96 bounds the gutter on long, wrapping messages.
  return Math.min(110, Math.max(20, Math.round(text.length * 4)));
}

// Sacrificial trailing token: a normal space + non-breaking space.
const CLIP_GUARD = ' \u00A0';

/**
 * Guards the final inline run of a markdown paragraph against Android's bold-text
 * accessibility setting (`font_weight_adjustment`), under which Fabric *drops* a Text's
 * last whitespace-delimited token during layout (not merely clips it — it vanishes even
 * with room to spare, so `clipPadRight` cannot help). react-native-markdown-display puts a
 * paragraph's inline runs inside one `textgroup` Text, so the drop hits its final run.
 * Appending a space + NBSP makes the NBSP the dropped token: it has width (so layout drops
 * it instead of the real word) but renders invisibly. Applied only to a textgroup's last
 * child so inline links/code don't gain mid-paragraph gaps; other runs pass through.
 */
export function markdownTailGuard(
  content: string,
  parentType: string | undefined,
  index: number | undefined,
  siblingCount: number | undefined,
): string {
  const isTail = parentType === 'textgroup' && index === (siblingCount ?? 0) - 1;
  return isTail ? content + CLIP_GUARD : content;
}
