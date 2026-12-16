import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatBytesProgress, percentLoaded, type UploadStatus } from '../state/uploadProgress.ts';
import type { UploadItem, UploadQueueApi } from '../hooks/useFileUploadQueue.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';

import type { ResolvedTheme } from '@forge/sdk';
import { Ionicons } from '@expo/vector-icons';
import { padForClip } from '../state/textPad.ts';

function statusBarColor(t: ResolvedTheme, status: UploadStatus): string {
  switch (status) {
    case 'success':
      return t.success;
    case 'error':
      return t.error;
    case 'canceled':
      return t.textMuted;
    default:
      return t.accent;
  }
}

export interface UploadSheetProps {
  visible: boolean;
  onClose: () => void;
  queue: UploadQueueApi;
}

export function UploadSheet({ visible, onClose, queue }: UploadSheetProps) {
  const styles = useStyles();
  // Keep the action row above the Android system-nav zone (Modal ignores SafeAreaView).
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheet, { paddingBottom: Math.max(32, 16 + insets.bottom) }]}
          onPress={() => undefined}
        >
          <Text style={styles.title}>Uploads</Text>
          <ScrollView style={styles.list}>
            {queue.items.length === 0 ? (
              <Text style={styles.muted}>No uploads</Text>
            ) : (
              queue.items.map((it) => (
                <UploadRow
                  key={it.id}
                  item={it}
                  onCancel={() => queue.cancel(it.id)}
                  onRetry={() => queue.retry(it.id)}
                />
              ))
            )}
          </ScrollView>
          <View style={styles.actions}>
            {!queue.hasActive && queue.items.length > 0 && (
              <Pressable onPress={queue.clear} style={styles.btn}>
                <Text style={styles.btnTxt}>{padForClip('Clear')}</Text>
              </Pressable>
            )}
            <Pressable onPress={onClose} style={[styles.btn, styles.btnPrimary]}>
              <Text style={[styles.btnTxt, styles.btnPrimaryTxt]}>{padForClip('Done')}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

interface UploadRowProps {
  item: UploadItem;
  onCancel: () => void;
  onRetry: () => void;
}

function UploadRow({ item, onCancel, onRetry }: UploadRowProps) {
  const t = useTheme();
  const styles = useStyles();
  const pct = percentLoaded({ loaded: item.loaded, total: item.total });
  const barFill = item.status === 'success' ? 100 : pct;
  const barColor = statusBarColor(t, item.status);
  const subText = formatBytesProgress({ loaded: item.loaded, total: item.total });
  const errorSuffix = item.status === 'error' && item.error ? ` — ${item.error}` : '';
  return (
    <View style={styles.row}>
      <View style={styles.rowMain}>
        <Text style={styles.rowName} numberOfLines={1}>
          {item.name}
        </Text>
        <Text style={styles.rowSub}>{subText + errorSuffix}</Text>
        <View style={styles.barTrack}>
          <View style={[styles.barFill, { width: `${barFill}%`, backgroundColor: barColor }]} />
        </View>
      </View>
      <View style={styles.rowEnd}>
        <UploadRowStatus status={item.status} onCancel={onCancel} onRetry={onRetry} />
      </View>
    </View>
  );
}

interface UploadRowStatusProps {
  status: UploadStatus;
  onCancel: () => void;
  onRetry: () => void;
}

function UploadRowStatus({ status, onCancel, onRetry }: UploadRowStatusProps) {
  const t = useTheme();
  const styles = useStyles();
  switch (status) {
    case 'uploading':
      return (
        <>
          <ActivityIndicator size="small" color={t.accent} />
          <Pressable onPress={onCancel} style={styles.endBtn} hitSlop={8}>
            <Ionicons name="close" size={20} color={t.error} />
          </Pressable>
        </>
      );
    case 'pending':
      return <Text style={styles.muted}>…</Text>;
    case 'success':
      return <Ionicons name="checkmark-circle" size={20} color={t.success} />;
    case 'canceled':
      return <Text style={styles.muted}>—</Text>;
    case 'error':
      return (
        <Pressable onPress={onRetry} style={styles.endBtn} hitSlop={8}>
          <Text style={styles.retryTxt}>{padForClip('Retry')}</Text>
        </Pressable>
      );
  }
}

const useStyles = makeStyles((t) => ({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: OVERLAY_SCRIM },
  sheet: {
    backgroundColor: t.surfaceSecondary,
    padding: t.spaceLg,
    paddingBottom: t.space2xl,
    borderTopLeftRadius: t.radXl,
    borderTopRightRadius: t.radXl,
  },
  title: { color: t.textPrimary, fontSize: 18, fontWeight: '600', marginBottom: 12 },
  list: { maxHeight: 360 },
  muted: { color: t.textMuted, fontSize: 14 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderSubtle,
  },
  rowMain: { flex: 1, paddingRight: 12 },
  rowName: { color: t.textPrimary, fontSize: 14, fontWeight: '500' },
  rowSub: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  barTrack: {
    height: 4,
    backgroundColor: t.surfaceTertiary,
    borderRadius: 2,
    marginTop: t.spaceSm,
    overflow: 'hidden',
  },
  barFill: { height: '100%', borderRadius: 2 },
  rowEnd: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    minWidth: 60,
    justifyContent: 'flex-end',
  },
  endBtn: { paddingHorizontal: t.spaceSm, paddingVertical: 4 },
  cancelTxt: { color: t.error, fontSize: 22, lineHeight: 22 },
  retryTxt: { color: t.accent, fontSize: 13, fontWeight: '600' },
  success: { color: t.success, fontSize: 16 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: t.spaceSm, marginTop: 12 },
  btn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    minWidth: 80,
    alignItems: 'center',
  },
  btnPrimary: { backgroundColor: t.accent },
  btnTxt: { color: t.textSecondary, fontSize: 15 },
  btnPrimaryTxt: { color: t.onAccent, fontWeight: '600' },
}));
