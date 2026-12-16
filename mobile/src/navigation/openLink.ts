import { Linking } from 'react-native';
import { decideLink } from '../state/linkPolicy.ts';
import { navigateToTarget } from './navigationRef.ts';

/** Open a tapped link from user content under the A-25 policy (see state/linkPolicy.ts). */
export function openUserLink(raw: string | null | undefined): void {
  const d = decideLink(raw);
  if (d.kind === 'open') void Linking.openURL(d.url).catch(() => undefined);
  else if (d.kind === 'route') navigateToTarget(d.target);
}

/**
 * react-native-markdown-display `onLinkPress`: we open the link ourselves and return false,
 * so the library never calls Linking.openURL with an unchecked URL.
 */
export function onMarkdownLinkPress(url: string): boolean {
  openUserLink(url);
  return false;
}
