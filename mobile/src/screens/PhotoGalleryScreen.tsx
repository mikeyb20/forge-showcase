import { useLayoutEffect } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View, type TextStyle } from 'react-native';
import { Image } from 'expo-image';
import { imagesApi, groupImagesByDate } from '@forge/sdk';
import { useRetryingImage } from '@forge/sdk-react';
import type { ImageStyle, StyleProp } from 'react-native';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { usePhotoList } from '../hooks/usePhotoList.ts';
import { chunkRows } from '../state/photoGrid.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { PhotoGalleryScreenProps } from '../navigation/types.ts';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';

const NUM_COLS = 3;

/** One grid photo. A fresh upload's thumbnail can 404 for a moment, so it asks again. */
function GridThumb({ fileId, style }: { fileId: number; style: StyleProp<ImageStyle> }) {
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(fileId));
  return (
    <Image
      source={{ uri: thumb.src }}
      style={style}
      contentFit="cover"
      cachePolicy="memory-disk"
      recyclingKey={`thumb_${fileId}`}
      onError={thumb.onError}
    />
  );
}

export function PhotoGalleryScreen({ navigation }: PhotoGalleryScreenProps) {
  const styles = useStyles();
  const t = useTheme();
  // usePhotoList already refetches page 1 on mount AND on tab refocus (e.g. after a
  // capture/upload in PhotosHome) — no screen-level useFocusEffect needed here.
  const { items, loading, refreshing, hasMore, loadMore, refresh } = usePhotoList();

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderIconButton
          icon="add"
          accessibilityLabel="Add photos"
          onPress={() => navigation.navigate('PhotosHome')}
        />
      ),
    });
  }, [navigation]);

  const sections = groupImagesByDate(items).map((g) => ({
    title: g.label,
    data: chunkRows(g.items, NUM_COLS),
  }));

  return (
    <SectionList
      style={styles.container}
      sections={sections}
      keyExtractor={(row, i) => row.map((p) => p.fileId).join('_') + '_' + i}
      renderSectionHeader={({ section }) => <Text style={styles.header}>{section.title}</Text>}
      renderItem={({ item: row }) => (
        <View style={styles.row}>
          {row.map((p) => (
            <Pressable
              key={p.fileId}
              style={styles.cell}
              onPress={() => navigation.navigate('PhotoDetail', { fileId: p.fileId })}
            >
              <GridThumb fileId={p.fileId} style={styles.thumb} />
            </Pressable>
          ))}
          {row.length < NUM_COLS &&
            Array.from({ length: NUM_COLS - row.length }).map((_, i) => (
              <View key={`pad_${i}`} style={styles.cell} />
            ))}
        </View>
      )}
      onEndReached={() => {
        if (hasMore) loadMore();
      }}
      onEndReachedThreshold={0.5}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.textPrimary} />
      }
      ListEmptyComponent={
        loading ? null : (
          <EmptyState
            title="No photos yet"
            description="Tap + to capture or upload your first photo."
          />
        )
      }
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  header: {
    color: t.textSecondary,
    fontSize: t.fontSizeSm,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    backgroundColor: t.surfacePrimary,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
  },
  row: { flexDirection: 'row', paddingHorizontal: 6 },
  cell: { flex: 1, aspectRatio: 1, padding: 2 },
  thumb: { flex: 1, borderRadius: t.radSm, backgroundColor: t.surfaceSecondary },
  addBtn: { paddingHorizontal: 8 },
  addTxt: { color: t.textPrimary, fontSize: 28, fontWeight: '300', lineHeight: 30 },
}));
