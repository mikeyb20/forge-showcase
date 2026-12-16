import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ScrollView, Text, View, type TextStyle } from 'react-native';
import Markdown from 'react-native-markdown-display';
import { onMarkdownLinkPress, openUserLink } from '../navigation/openLink.ts';
import { Ionicons } from '@expo/vector-icons';
import { coverKey, getApiClient, noteCardFacts, projectsApi, type ProjectWithFiles } from '@forge/sdk';
import { useAuth, useGameForProject, useProjectActivity, useProjectNotes } from '@forge/sdk-react';
import { navigationRef } from '../navigation/navigationRef.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { markdownRules, markdownStyles } from '../components/markdownTheme.tsx';
import { projectCoverUrl, projectLinks, projectStatusLabel } from '../state/projectList.ts';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { useCoverShades } from '@forge/sdk-react';
import { formatRelativeDate } from '../state/relativeDate.ts';
import { projectActivityView } from '../state/projectActivity.ts';
import { gameCardView } from '../state/gameCard.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { useFontName } from '../theme/FontContext.ts';
import { applyFont } from '../theme/applyFont.ts';
import type { ProjectDetailScreenProps } from '../navigation/types.ts';

// Read-only: no create, edit or delete on the phone.
export function ProjectDetailScreen({ route, navigation }: ProjectDetailScreenProps) {
  const { projectId, projectTitle } = route.params;
  const styles = useStyles();
  const t = useTheme();
  const font = useFontName();
  const [project, setProject] = useState<ProjectWithFiles | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { user } = useAuth();
  // AC-16: the owner sees the notes linked to this project.
  const isOwner = project !== null && user?.id === project.owner_id;
  const linked = useProjectNotes(projectId, isOwner);
  // Item 42: where it's at + recent commits, the owner's GitHub-linked projects only.
  const activity = useProjectActivity(projectId, isOwner && !!project?.github_url);
  const cover = useCoverShades('project', [coverKey({ id: projectId })]);
  // Fix item 80: the games need a computer, so the phone shows a card instead of a Play button.
  const game = useGameForProject(project?.github_url ?? null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    projectsApi
      .get(projectId)
      .then((p) => {
        if (active) setProject(p);
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : 'Unknown error');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const title = project?.title || projectTitle;
  useLayoutEffect(() => {
    navigation.setOptions({ title: title || 'Project' });
  }, [navigation, title]);

  if (loading && !project) {
    return (
      <View style={[styles.container, styles.pad]}>
        <Skeleton lines={6} height={24} />
      </View>
    );
  }

  if (!project) {
    return (
      <View style={[styles.container, styles.center]}>
        <EmptyState
          title="Couldn't load project"
          description={error ?? 'Project not found.'}
          action={<Button label="Retry" onPress={retry} />}
        />
      </View>
    );
  }

  const status = projectStatusLabel(project.status);
  const area = project.area?.trim();
  const links = projectLinks(project);
  const updated = formatRelativeDate(project.updated_at);
  const meta = [
    project.owner_username ? `@${project.owner_username}` : null,
    updated ? `Updated ${updated}` : null,
  ].filter(Boolean);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* Fix list 70: the project's cover (real image, else its repickable placeholder). */}
      <View style={styles.head}>
        <CoverTile
          type="project"
          name={project.title || 'Untitled'}
          shade={cover.shades[coverKey(project)]}
          imageUrl={projectCoverUrl(
            project,
            getApiClient().getBaseUrl(),
            getApiClient().getUrlToken(),
          )}
          size={96}
          onRepick={(shade) => cover.setShade(coverKey(project), shade)}
        />
        <View style={styles.headText}>
          <Text style={styles.title}>{project.title || 'Untitled'}</Text>
          {meta.length > 0 && <Text style={styles.meta}>{meta.join(' · ')}</Text>}
        </View>
      </View>

      {(status || area || project.tags.length > 0) && (
        <View style={styles.chips}>
          {status && <Badge tone="accent" label={status} />}
          {area ? <Badge label={area} /> : null}
          {project.tags.map((tag) => (
            <Badge key={tag} label={`#${tag}`} />
          ))}
        </View>
      )}

      {links.length > 0 && (
        <Card style={styles.links}>
          {links.map((link) => (
            <ListRow
              key={link.kind}
              leading={
                <Ionicons
                  name={link.kind === 'github' ? 'logo-github' : 'globe-outline'}
                  size={20}
                  color={t.textSecondary}
                />
              }
              title={link.label}
              subtitle={link.url}
              trailing={<Ionicons name="open-outline" size={18} color={t.textMuted} />}
              onPress={() => openUserLink(link.url)}
            />
          ))}
        </Card>
      )}

      {game && (
        <Card style={styles.gameCard}>
          {(() => {
            const v = gameCardView(game);
            return (
              <View style={styles.gameRow} testID="game-play-on-computer">
                <Ionicons name="desktop-outline" size={24} color={t.textSecondary} />
                <View style={styles.headText}>
                  <Text style={styles.sectionTitle}>{v.title}</Text>
                  <Text style={styles.noteText}>{v.body}</Text>
                  <Text style={styles.mutedSmall}>{v.buildLine}</Text>
                </View>
              </View>
            );
          })()}
        </Card>
      )}

      {isOwner && project.github_url && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Where it&apos;s at</Text>
          {activity.loading || activity.error || !activity.activity ? (
            <Text style={styles.mutedSmall}>
              {activity.error ?? (activity.loading ? 'Loading…' : '')}
            </Text>
          ) : (
            (() => {
              const v = projectActivityView(activity.activity);
              return (
                <>
                  {v.note && (
                    <Card>
                      {v.note.maturity && (
                        <View style={styles.chipsTight}>
                          <Badge label={v.note.maturity} />
                        </View>
                      )}
                      {v.note.text ? <Text style={styles.noteText}>{v.note.text}</Text> : null}
                      {v.note.next ? <Text style={styles.noteText}>Next: {v.note.next}</Text> : null}
                      {v.note.updated ? (
                        <Text style={styles.mutedSmall}>Note updated {v.note.updated}</Text>
                      ) : null}
                    </Card>
                  )}
                  {v.noteError && <Text style={styles.mutedSmall}>{v.noteError}</Text>}
                  <Text style={styles.sectionTitle}>
                    Recent commits{v.stale ? ' (refreshing)' : ''}
                  </Text>
                  {v.commitsMessage ? (
                    <Text style={styles.mutedSmall}>{v.commitsMessage}</Text>
                  ) : (
                    <Card style={styles.links}>
                      {v.commits.map((c) => (
                        <ListRow
                          key={c.key}
                          title={c.title}
                          subtitle={c.subtitle}
                          trailing={
                            c.url ? <Ionicons name="open-outline" size={18} color={t.textMuted} /> : undefined
                          }
                          onPress={c.url ? () => openUserLink(c.url) : undefined}
                        />
                      ))}
                    </Card>
                  )}
                </>
              );
            })()
          )}
        </View>
      )}

      {isOwner && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Notes</Text>
          {linked.notes.length === 0 ? (
            <Text style={styles.mutedSmall}>
              {linked.error ?? (linked.loading ? 'Loading…' : 'No notes linked to this project yet.')}
            </Text>
          ) : (
            <Card style={styles.links}>
              {linked.notes.map((n) => {
                const facts = noteCardFacts(n);
                return (
                  <ListRow
                    key={n.id}
                    title={facts.title}
                    subtitle={`${facts.kindLabel} · ${facts.date}`}
                    trailing={<Ionicons name="chevron-forward" size={18} color={t.textMuted} />}
                    onPress={() => {
                      if (!navigationRef.isReady()) return;
                      navigationRef.navigate('Tabs', {
                        screen: 'Notes',
                        params: { screen: 'NoteDetail', params: { noteId: n.id } },
                      });
                    }}
                  />
                );
              })}
            </Card>
          )}
          {linked.hasMore && <Button variant="tonal" label="Load more" onPress={linked.loadMore} />}
        </View>
      )}

      {project.description_md?.trim() ? (
        <View style={styles.body}>
          <Markdown style={applyFont(markdownStyles(t), font)} rules={markdownRules} onLinkPress={onMarkdownLinkPress}>
            {project.description_md}
          </Markdown>
        </View>
      ) : (
        <Text style={styles.muted}>No description.</Text>
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { justifyContent: 'center' },
  pad: { padding: t.spaceLg },
  content: { padding: t.spaceLg, paddingBottom: 40 },
  head: { flexDirection: 'row', alignItems: 'center', gap: t.spaceLg },
  headText: { flex: 1 },
  title: {
    color: t.textPrimary,
    fontSize: t.fontSize2xl,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
  meta: { color: t.textMuted, fontSize: t.fontSizeSm, marginTop: t.spaceXs },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: t.spaceSm, marginTop: t.spaceMd },
  links: { padding: 0, overflow: 'hidden', marginTop: t.spaceLg },
  body: { marginTop: t.spaceLg },
  muted: { color: t.textMuted, fontSize: t.fontSizeMd, marginTop: t.spaceLg },
  section: { marginTop: t.spaceLg, gap: t.spaceSm },
  sectionTitle: {
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
  },
  mutedSmall: { color: t.textMuted, fontSize: t.fontSizeSm },
  chipsTight: { flexDirection: 'row', marginBottom: t.spaceXs },
  noteText: { color: t.textPrimary, fontSize: t.fontSizeMd, marginBottom: t.spaceXs },
  gameCard: { marginTop: t.spaceLg },
  gameRow: { flexDirection: 'row', alignItems: 'flex-start', gap: t.spaceMd },
}));
