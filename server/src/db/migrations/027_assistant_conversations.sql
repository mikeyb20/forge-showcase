-- 027: saved assistant conversations (docs/assistant.md "Conversations").
--
-- The /assistant page keeps separate chats per user. POST /assistant with a conversation_id
-- stores the user's turn here, builds the model's history from the stored turns, and stores
-- the reply when it is ready. The header panel's chat is not stored (no conversation_id).
--
-- title: '' until the first user message names it (first ~60 characters, cut at a word);
--   the owner can rename it (1 to 120 characters).
-- assistant_messages.content: the user's words (at most AssistantService::MAX_MESSAGE), or
--   the reply's one-line message.
-- assistant_messages.reply: the whole reply object on assistant rows (skill, status, data,
--   model...) so the page can show the same cards again. It never holds a confirm_token:
--   those are one-time and stay in server memory only. A failed request is stored as
--   {"status": "error", "message": ...} and left out of the model's history.
-- Forward-only, new tables only: safe on the live database.
CREATE TABLE IF NOT EXISTS assistant_conversations (
    id          SERIAL PRIMARY KEY,
    owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       VARCHAR(120) NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived    BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_assistant_conversations_owner_updated
    ON assistant_conversations (owner_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS assistant_messages (
    id               BIGSERIAL PRIMARY KEY,
    conversation_id  INTEGER NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
    role             VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant')),
    content          TEXT NOT NULL,
    reply            JSONB NULL,
    request_id       VARCHAR(40) NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assistant_messages_conversation_created
    ON assistant_messages (conversation_id, created_at, id);
