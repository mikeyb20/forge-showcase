export { AuthContext, AuthProvider } from './AuthProvider.tsx';
export type {
  AuthContextValue,
  AuthProviderProps,
  LoginOutcome,
  SignupRequest,
} from './AuthProvider.tsx';
export { useAuth } from './useAuth.ts';

export { WebSocketContext, WebSocketProvider } from './WebSocketProvider.tsx';
export type {
  MessageHandler,
  WebSocketContextValue,
  WebSocketProviderProps,
} from './WebSocketProvider.tsx';
export { useWebSocket } from './useWebSocket.ts';
export type { UseWebSocketReturn } from './useWebSocket.ts';

export { ChatContext, ChatProvider } from './ChatProvider.tsx';
export type { ChatContextValue, ChatProviderProps } from './ChatProvider.tsx';
export { useChat } from './useChat.ts';
export { ChatUnreadContext, ChatUnreadProvider } from './ChatUnreadProvider.tsx';
export type { ChatUnreadContextValue } from './ChatUnreadProvider.tsx';
export { useChatUnread } from './useChatUnread.ts';
export { useChannel } from './useChannel.ts';
export type { UseChannelResult } from './useChannel.ts';

export { PresenceContext, PresenceProvider } from './PresenceProvider.tsx';
export type { PresenceContextValue, PresenceProviderProps } from './PresenceProvider.tsx';
export { usePresence } from './usePresence.ts';

export { MAX_CROSSFADE_SECONDS, PlayerContext, PlayerProvider } from './PlayerProvider.tsx';
export type {
  PlayerContextValue,
  PlayerPersistence,
  PlayerProviderProps,
} from './PlayerProvider.tsx';
export { usePlayer } from './usePlayer.ts';

export { ASSISTANT_MESSAGE_PAGE, friendlyAssistantError, useAssistant } from './useAssistant.ts';
export type { AssistantEntry, UseAssistantOptions, UseAssistantResult } from './useAssistant.ts';

export { useMyProjects } from './useMyProjects.ts';
export { useTagNames } from './useTagNames.ts';
export { useCoverShades } from './useCoverShades.ts';
export { resetCoverShades } from './useCoverShades.ts';
export type { CoverShades } from './useCoverShades.ts';
export { useProjectNotes } from './useProjectNotes.ts';
export type { ProjectNotes } from './useProjectNotes.ts';
export { useProjectActivity } from './useProjectActivity.ts';
export type { ProjectActivityState } from './useProjectActivity.ts';
export { useRetryingImage, IMAGE_RETRY_DELAYS_MS } from './useRetryingImage.ts';
export type { RetryingImage } from './useRetryingImage.ts';
export {
  CONVERSATION_PAGE,
  UNTITLED_CHAT,
  blankConversation,
  conversationTitle,
  useConversations,
} from './useConversations.ts';
export type { ConversationsState } from './useConversations.ts';
export { GAMES_CACHE_MS, resetGames, useGameForProject, useGames } from './useGames.ts';
export type { GamesState } from './useGames.ts';
export { GAME_BUILDS_POLL_MS, useGameBuilds } from './useGameBuilds.ts';
export type { GameBuildAction, GameBuildsState } from './useGameBuilds.ts';
