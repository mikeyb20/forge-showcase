import { Text } from 'react-native';
import type { ReactNode } from 'react';
import type { ResolvedTheme } from '@forge/sdk';
import { markdownTailGuard } from '../state/textPad.ts';

// Shared react-native-markdown-display setup (NoteDetail, ProjectDetail):
// `<Markdown style={markdownStyles(t)} rules={markdownRules}>`.

// A markdown AST node carries leaf `content`, an `index` among its siblings, a node
// `type`, and/or nested `children`.
type MdNode = { key: string; type?: string; content?: string; index?: number; children?: MdNode[] };

// Override the `text` rule to guard a paragraph's final inline run against Android's
// bold-text accessibility drop (see `markdownTailGuard`). Other rules fall back to the
// library defaults.
export const markdownRules = {
  text: (
    node: MdNode,
    _children: ReactNode,
    parents: MdNode[],
    styles: { text?: object },
    inheritedStyles: object = {},
  ) => {
    const parent = parents[0];
    const content = markdownTailGuard(
      node.content ?? '',
      parent?.type,
      node.index,
      parent?.children?.length,
    );
    return (
      <Text key={node.key} style={[inheritedStyles, styles.text]}>
        {content}
      </Text>
    );
  },
};

// Rule-keyed styles for react-native-markdown-display, derived from the theme.
export function markdownStyles(t: ResolvedTheme) {
  return {
    body: { color: t.textPrimary, fontSize: t.fontSizeMd, lineHeight: 24 },
    heading1: {
      color: t.textPrimary,
      fontSize: t.fontSize2xl,
      fontWeight: '600' as const,
      marginTop: 12,
      marginBottom: 6,
    },
    heading2: {
      color: t.textPrimary,
      fontSize: t.fontSizeXl,
      fontWeight: '600' as const,
      marginTop: 10,
      marginBottom: 4,
    },
    heading3: {
      color: t.textPrimary,
      fontSize: t.fontSizeLg,
      fontWeight: '600' as const,
      marginTop: 8,
      marginBottom: 4,
    },
    link: { color: t.accent },
    blockquote: {
      backgroundColor: t.surfaceSecondary,
      borderLeftColor: t.borderDefault,
      borderLeftWidth: 3,
      paddingHorizontal: 10,
    },
    code_inline: {
      backgroundColor: t.surfaceTertiary,
      color: t.textPrimary,
      borderRadius: 4,
      paddingHorizontal: 4,
    },
    code_block: {
      backgroundColor: t.surfaceTertiary,
      color: t.textPrimary,
      borderRadius: 8,
      padding: 10,
    },
    fence: {
      backgroundColor: t.surfaceTertiary,
      color: t.textPrimary,
      borderRadius: 8,
      padding: 10,
      borderWidth: 0,
    },
    hr: { backgroundColor: t.borderDefault },
    bullet_list_icon: { color: t.textSecondary },
    ordered_list_icon: { color: t.textSecondary },
  };
}

// Reading layout for reports (F-16, AC-139 on phone): 17 pt body with a
// generous line height, larger headings, space between paragraphs, and an
// accent rule under second-level headings. Same rule keys as markdownStyles.
export function readingMarkdownStyles(t: ResolvedTheme) {
  const base = markdownStyles(t);
  return {
    ...base,
    body: { color: t.textPrimary, fontSize: 17, lineHeight: 29 },
    paragraph: { marginTop: 8, marginBottom: 8 },
    heading1: { ...base.heading1, fontSize: 26, lineHeight: 32, fontWeight: '700' as const },
    heading2: {
      color: t.accent,
      fontSize: 21,
      lineHeight: 28,
      fontWeight: '600' as const,
      marginTop: 22,
      marginBottom: 8,
      paddingBottom: 6,
      borderBottomWidth: 1,
      borderBottomColor: t.borderSubtle,
    },
    heading3: { ...base.heading3, fontSize: 18, lineHeight: 25, marginTop: 16 },
    list_item: { marginTop: 3, marginBottom: 3 },
    bullet_list: { marginTop: 4, marginBottom: 4 },
    ordered_list: { marginTop: 4, marginBottom: 4 },
    table: { borderWidth: 1, borderColor: t.borderSubtle, borderRadius: 6 },
    th: { padding: 6, backgroundColor: t.surfaceTertiary },
    td: { padding: 6, borderColor: t.borderSubtle },
  };
}
