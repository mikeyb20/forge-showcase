import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { NavigatorScreenParams } from '@react-navigation/native';
import type { UploadInput } from '../state/uploadProgress.ts';
import type { CaptureDraft } from '../state/shareCapture.ts';

export type AuthStackParamList = {
  Login: { serverName?: string } | undefined;
  Signup: { inviteCode?: string; serverName?: string } | undefined;
};

export type LoginScreenProps = NativeStackScreenProps<AuthStackParamList, 'Login'>;
export type SignupScreenProps = NativeStackScreenProps<AuthStackParamList, 'Signup'>;

export type ChatStackParamList = {
  ChannelList: { mode?: 'sharePick' } | undefined;
  MessageThread: { channelId: number; channelName?: string; fromShare?: boolean };
  ChannelInfo: { channelId: number };
};

export type ChannelListScreenProps = NativeStackScreenProps<ChatStackParamList, 'ChannelList'>;
export type MessageThreadScreenProps = NativeStackScreenProps<ChatStackParamList, 'MessageThread'>;
export type ChannelInfoScreenProps = NativeStackScreenProps<ChatStackParamList, 'ChannelInfo'>;

export type FilesStackParamList = {
  FolderBrowser: { folderId: number | null; folderName?: string };
  FileDetail: { fileId: number };
};

export type FolderBrowserScreenProps = NativeStackScreenProps<FilesStackParamList, 'FolderBrowser'>;
export type FileDetailScreenProps = NativeStackScreenProps<FilesStackParamList, 'FileDetail'>;

/** The in-app Library (F-40, M-45), nested in the More stack (More > Tools > Library). */
export type LibraryStackParamList = {
  /** Books, and the library-wide search in one language (AC-257). */
  LibraryHome: { q?: string; lang?: string } | undefined;
  /** One book: open it, or search inside it with title suggestions. */
  LibraryBook: { book: string; q?: string };
  /** An article in the in-app web view (AC-266). `path` is still URL-encoded. */
  LibraryArticle: { book: string; path: string; hash?: string };
};

export type LibraryHomeScreenProps = NativeStackScreenProps<LibraryStackParamList, 'LibraryHome'>;
export type LibraryBookScreenProps = NativeStackScreenProps<LibraryStackParamList, 'LibraryBook'>;
export type LibraryArticleScreenProps = NativeStackScreenProps<LibraryStackParamList, 'LibraryArticle'>;

export type MoreStackParamList = {
  MoreMenu: undefined;
  ProfileEdit: undefined;
  ChangePassword: undefined;
  TwoStep: undefined;
  NotificationPrefs: undefined;
  Notifications: undefined;
  Appearance: undefined;
  Calculator: undefined;
  About: undefined;
  Assistant: undefined;
  /** The simple to-do list (E12, D-131). */
  Todos: undefined;
  Library: NavigatorScreenParams<LibraryStackParamList> | undefined;
};

export type MoreMenuScreenProps = NativeStackScreenProps<MoreStackParamList, 'MoreMenu'>;
export type ProfileEditScreenProps = NativeStackScreenProps<MoreStackParamList, 'ProfileEdit'>;
export type ChangePasswordScreenProps = NativeStackScreenProps<MoreStackParamList, 'ChangePassword'>;
export type TwoStepScreenProps = NativeStackScreenProps<MoreStackParamList, 'TwoStep'>;
export type NotificationPrefsScreenProps = NativeStackScreenProps<MoreStackParamList, 'NotificationPrefs'>;
export type NotificationsScreenProps = NativeStackScreenProps<MoreStackParamList, 'Notifications'>;
export type AppearanceScreenProps = NativeStackScreenProps<MoreStackParamList, 'Appearance'>;
export type CalculatorScreenProps = NativeStackScreenProps<MoreStackParamList, 'Calculator'>;
export type AssistantScreenProps = NativeStackScreenProps<MoreStackParamList, 'Assistant'>;
export type TodoListScreenProps = NativeStackScreenProps<MoreStackParamList, 'Todos'>;

export type NotesStackParamList = {
  /** kind 'report' = the Reports list; openLatest opens the newest report (AC-55). */
  NoteList: { kind?: 'report'; openLatest?: boolean } | undefined;
  /** The caller's inbox items (AC-06), opened from the Apps sheet or Home (D-14). */
  Inbox: undefined;
  NoteDetail: { noteId: number };
  /** Create when noteId is absent; state 'inbox' when created from the Inbox. */
  NoteEdit: { noteId?: number; state?: 'inbox' };
};

export type NoteListScreenProps = NativeStackScreenProps<NotesStackParamList, 'NoteList' | 'Inbox'>;
export type NoteDetailScreenProps = NativeStackScreenProps<NotesStackParamList, 'NoteDetail'>;
export type NoteEditScreenProps = NativeStackScreenProps<NotesStackParamList, 'NoteEdit'>;

export type PhotosStackParamList = {
  PhotoGallery: undefined;
  PhotoDetail: { fileId: number };
  PhotosHome: undefined; // capture screen from chunk 65
};

export type PhotoGalleryScreenProps = NativeStackScreenProps<PhotosStackParamList, 'PhotoGallery'>;
export type PhotoDetailScreenProps = NativeStackScreenProps<PhotosStackParamList, 'PhotoDetail'>;
export type PhotosHomeScreenProps = NativeStackScreenProps<PhotosStackParamList, 'PhotosHome'>;

export type CalendarStackParamList = {
  CalendarAgenda: undefined;
  EventDetail: { eventId: number };
  EventEdit: { eventId?: number; dateKey?: string }; // create when eventId is absent
};

export type CalendarAgendaScreenProps = NativeStackScreenProps<
  CalendarStackParamList,
  'CalendarAgenda'
>;
export type EventDetailScreenProps = NativeStackScreenProps<CalendarStackParamList, 'EventDetail'>;
export type EventEditScreenProps = NativeStackScreenProps<CalendarStackParamList, 'EventEdit'>;

export type MusicStackParamList = {
  PlaylistList: undefined;
  PlaylistDetail: { playlistId: number; playlistName?: string };
  AllTracks: undefined;
};

export type PlaylistListScreenProps = NativeStackScreenProps<MusicStackParamList, 'PlaylistList'>;
export type PlaylistDetailScreenProps = NativeStackScreenProps<
  MusicStackParamList,
  'PlaylistDetail'
>;
export type AllTracksScreenProps = NativeStackScreenProps<MusicStackParamList, 'AllTracks'>;

export type ProjectsStackParamList = {
  ProjectList: undefined;
  ProjectDetail: { projectId: number; projectTitle?: string };
};

export type ProjectListScreenProps = NativeStackScreenProps<ProjectsStackParamList, 'ProjectList'>;
export type ProjectDetailScreenProps = NativeStackScreenProps<
  ProjectsStackParamList,
  'ProjectDetail'
>;

// Five visible tabs (Home, Files, Music, Chat, Apps); the rest are hidden routes reached
// from the Apps sheet, deep links and cross-stack navigation (see tabRoutes.ts). Params
// are optional where an Apps tile opens the route as-is, keeping its stack's place.
export type RootTabParamList = {
  Home: undefined;
  Files: NavigatorScreenParams<FilesStackParamList>;
  Music: NavigatorScreenParams<MusicStackParamList>;
  Chat: NavigatorScreenParams<ChatStackParamList>;
  Apps: undefined;
  Notes: NavigatorScreenParams<NotesStackParamList> | undefined;
  Photos: NavigatorScreenParams<PhotosStackParamList> | undefined;
  Calendar: NavigatorScreenParams<CalendarStackParamList> | undefined;
  Projects: NavigatorScreenParams<ProjectsStackParamList> | undefined;
  More: NavigatorScreenParams<MoreStackParamList>;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<RootTabParamList>;
  NowPlaying: undefined;
  Queue: undefined;
  Search: undefined;
  ShareTarget: { inputs: UploadInput[] };
  /** Text or a link shared from another app, saved to the inbox (F-05). */
  Capture: { draft: CaptureDraft };
};

export type NowPlayingScreenProps = NativeStackScreenProps<RootStackParamList, 'NowPlaying'>;
export type QueueScreenProps = NativeStackScreenProps<RootStackParamList, 'Queue'>;
export type SearchScreenProps = NativeStackScreenProps<RootStackParamList, 'Search'>;
export type ShareTargetScreenProps = NativeStackScreenProps<RootStackParamList, 'ShareTarget'>;
export type CaptureScreenProps = NativeStackScreenProps<RootStackParamList, 'Capture'>;
