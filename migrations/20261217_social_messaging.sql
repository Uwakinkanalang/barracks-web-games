-- Barracks Friends social messaging foundation (forward-only; safe to apply once)
CREATE TABLE IF NOT EXISTS social_conversations (
  id bigserial PRIMARY KEY,
  conversation_type text NOT NULL DEFAULT 'direct' CHECK (conversation_type IN ('direct','group')),
  created_by_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
  group_name text,
  participant_low_user_id bigint REFERENCES game_users(id) ON DELETE CASCADE,
  participant_high_user_id bigint REFERENCES game_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz,
  CHECK (
    (conversation_type='direct' AND participant_low_user_id IS NOT NULL AND participant_high_user_id IS NOT NULL AND participant_low_user_id < participant_high_user_id)
    OR
    (conversation_type='group' AND participant_low_user_id IS NULL AND participant_high_user_id IS NULL)
  ),
  UNIQUE (participant_low_user_id, participant_high_user_id)
);
CREATE TABLE IF NOT EXISTS social_conversation_members (
  conversation_id bigint NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_read_at timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS social_messages (
  id bigserial PRIMARY KEY,
  conversation_id bigint NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  sender_user_id bigint NOT NULL REFERENCES game_users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS social_conversation_members_user_idx ON social_conversation_members (user_id, conversation_id);
CREATE INDEX IF NOT EXISTS social_messages_conversation_idx ON social_messages (conversation_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS social_messages_sender_idx ON social_messages (sender_user_id, created_at DESC);
