import { describe, expect, it } from 'vitest';
import { captureFromShare, captureRequest } from './shareCapture.ts';

// M-06 (F-05): text and link shares become inbox items.
describe('captureFromShare', () => {
  it('AC-19: plain text becomes a note with the text as its body, first line as title', () => {
    const d = captureFromShare({ text: 'Buy filters\nfor the furnace', webUrl: null });
    expect(d).toEqual({ kind: 'note', title: 'Buy filters', body: 'Buy filters\nfor the furnace', url: null });
    expect(captureRequest(d!, d!.title)).toEqual({
      title: 'Buy filters',
      bodyMd: 'Buy filters\nfor the furnace',
      kind: 'note',
      state: 'inbox',
      source: 'share',
    });
  });

  it('AC-20: a link becomes a bookmark titled from the app-given page title', () => {
    const d = captureFromShare({
      text: 'https://example.com/a',
      webUrl: 'https://example.com/a',
      meta: { title: 'Example page' },
    });
    expect(d).toEqual({ kind: 'bookmark', title: 'Example page', body: '', url: 'https://example.com/a' });
    expect(captureRequest(d!, d!.title)).toMatchObject({ kind: 'bookmark', url: 'https://example.com/a', state: 'inbox', source: 'share' });
  });

  it('AC-20: without a page title, uses the text around the link, else the host', () => {
    expect(
      captureFromShare({ text: 'Great read https://www.example.com/x', webUrl: 'https://www.example.com/x' })?.title,
    ).toBe('Great read');
    expect(captureFromShare({ text: 'https://www.example.com/x', webUrl: 'https://www.example.com/x' })?.title).toBe(
      'example.com',
    );
  });

  // Fix 46: Chrome can send the page link only inside the text, with no webUrl.
  describe('Chrome shares with the link in the text', () => {
    const url = 'https://www.example.com/article?id=7';

    it('a text that is only a link becomes a bookmark titled with the host', () => {
      expect(captureFromShare({ text: url, webUrl: null })).toEqual({
        kind: 'bookmark',
        title: 'example.com',
        body: '',
        url,
      });
    });

    it('"Title https://…" is titled from the text before the link', () => {
      const d = captureFromShare({ text: `Great article - ${url}`, webUrl: null });
      expect(d).toMatchObject({ kind: 'bookmark', title: 'Great article', url });
      expect(captureFromShare({ text: `Read this: ${url}` })?.title).toBe('Read this');
    });

    it('a title on the line before the link is used', () => {
      expect(captureFromShare({ text: `Page title\n${url}`, webUrl: null })).toMatchObject({
        kind: 'bookmark',
        title: 'Page title',
        body: 'Page title',
        url,
      });
    });

    it('a meta title wins over the text', () => {
      const d = captureFromShare({ text: `Something ${url}`, webUrl: null, meta: { title: 'Real page title' } });
      expect(d).toMatchObject({ kind: 'bookmark', title: 'Real page title', url });
    });

    it('webUrl shares are unchanged', () => {
      expect(captureFromShare({ text: `Look ${url}`, webUrl: url })).toEqual({
        kind: 'bookmark',
        title: 'Look',
        body: 'Look',
        url,
      });
    });

    it('a link in the middle of a paragraph stays a note', () => {
      const text = `I read ${url} yesterday and it was good.`;
      expect(captureFromShare({ text, webUrl: null })).toEqual({ kind: 'note', title: text, body: text, url: null });
    });
  });

  it('long first lines are cut for the title; the body keeps all the text', () => {
    const long = 'x'.repeat(200);
    const d = captureFromShare({ text: long });
    expect(d!.title.length).toBeLessThanOrEqual(80);
    expect(d!.body).toBe(long);
  });

  it('nothing to save gives null; a non-http "link" is treated as text', () => {
    expect(captureFromShare({ text: '  ', webUrl: null })).toBeNull();
    expect(captureFromShare({})).toBeNull();
    expect(captureFromShare({ text: 'ftp://x.y', webUrl: 'ftp://x.y' })?.kind).toBe('note');
  });

  it('an edited title wins; an emptied title falls back to the draft title', () => {
    const d = captureFromShare({ text: 'hello' })!;
    expect(captureRequest(d, 'Renamed').title).toBe('Renamed');
    expect(captureRequest(d, '   ').title).toBe('hello');
  });
});

describe('captureErrorMessage (AC-23)', () => {
  it('says the server is unreachable on a network error, else gives the reason', async () => {
    const { NetworkError, SdkError } = await import('@forge/sdk');
    const { captureErrorMessage } = await import('./shareCapture.ts');
    expect(captureErrorMessage(new NetworkError('Request timed out'))).toMatch(/Can't reach your Forge server/);
    expect(captureErrorMessage(new SdkError(0, 'x'))).toMatch(/Can't reach/);
    expect(captureErrorMessage(new SdkError(400, 'A bookmark needs a link'))).toBe("Couldn't save: A bookmark needs a link");
    expect(captureErrorMessage('?')).toBe("Couldn't save. Try again.");
  });
});
