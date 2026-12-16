import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import Pdf from 'react-native-pdf';
import { filesApi, getApiClient } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

/** Inline PDF preview backed by react-native-pdf, fed the authenticated token-in-query URL. */
export function PdfPreview({ fileId }: { fileId: number }) {
  const t = useTheme();
  const styles = useStyles();
  const [uri, setUri] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);

  // Refresh the token before building the token-in-query URL (mirrors viewUrl usage elsewhere);
  // best-effort — viewUrl still carries the last token if the refresh fails.
  useEffect(() => {
    let cancelled = false;
    const build = () => { if (!cancelled) setUri(filesApi.viewUrl(fileId)); };
    getApiClient().ensureFreshToken().then(build).catch(build);
    return () => { cancelled = true; };
  }, [fileId]);

  if (error) {
    return <Text style={styles.muted}>Couldn’t load PDF — use Download or Share below.</Text>;
  }
  if (!uri) return <ActivityIndicator style={styles.loading} color={t.accent} />;

  return (
    <View style={styles.pdfWrap}>
      <Pdf
        source={{ uri, cache: true }}
        trustAllCerts={false}
        onLoadComplete={(numberOfPages) => setPages(numberOfPages)}
        onPageChanged={(p) => setPage(p)}
        onError={() => setError(true)}
        style={styles.pdf}
      />
      {pages > 1 && <Text style={styles.pageHint}>Page {page} / {pages}</Text>}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  pdfWrap: {
    // true-black letterbox behind page renders (intentional, theme-independent)
    width: '100%', aspectRatio: 1 / 1.3, backgroundColor: '#000',
    borderRadius: t.radMd, marginBottom: t.spaceLg, overflow: 'hidden',
  },
  pdf: { flex: 1, width: '100%', backgroundColor: '#000' },
  pageHint: {
    position: 'absolute', bottom: 8, right: 8,
    color: t.textPrimary, fontSize: 12, backgroundColor: '#000a',
    paddingHorizontal: t.spaceSm, paddingVertical: 2, borderRadius: t.radLg,
  },
  muted: { color: t.textMuted, fontSize: 13, marginBottom: 16 },
  loading: { marginVertical: 24 },
}));
