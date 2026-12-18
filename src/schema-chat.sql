CREATE TABLE IF NOT EXISTS chat_messages (
  kind text NOT NULL,
  group_id integer NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  author_id integer NOT NULL REFERENCES users(id),
  author_name text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  reply_to bigint,
  client_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind, group_id, id),
  UNIQUE (kind, group_id, author_id, client_id),
  FOREIGN KEY (kind, group_id, reply_to) REFERENCES chat_messages(kind, group_id, id),
  CONSTRAINT chat_messages_scope_check
    CHECK ((kind = 'group' AND group_id = 0) OR (kind IN ('branch', 'project', 'direct') AND group_id > 0))
);

CREATE TABLE IF NOT EXISTS chat_read_markers (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  group_id integer NOT NULL,
  message_id bigint NOT NULL,
  PRIMARY KEY (user_id, kind, group_id),
  FOREIGN KEY (kind, group_id, message_id) REFERENCES chat_messages(kind, group_id, id)
);

CREATE TABLE IF NOT EXISTS chat_attachments (
  kind text NOT NULL,
  group_id integer NOT NULL,
  message_id bigint NOT NULL,
  media_kind text NOT NULL CHECK (media_kind IN ('file','voice')),
  filename text NOT NULL,
  mime_type text NOT NULL,
  document bytea NOT NULL CHECK (octet_length(document) BETWEEN 1 AND 20971520),
  PRIMARY KEY (kind,group_id,message_id),
  FOREIGN KEY (kind,group_id,message_id) REFERENCES chat_messages(kind,group_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS chat_calls (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  group_id integer NOT NULL,
  caller_id integer NOT NULL REFERENCES users(id),
  callee_id integer NOT NULL REFERENCES users(id),
  offer text NOT NULL,
  answer text,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '80 seconds',
  caller_seen timestamptz NOT NULL DEFAULT now(),
  callee_seen timestamptz,
  CHECK (caller_id <> callee_id)
);
CREATE INDEX IF NOT EXISTS chat_calls_caller ON chat_calls(caller_id);
CREATE INDEX IF NOT EXISTS chat_calls_callee ON chat_calls(callee_id);
CREATE INDEX IF NOT EXISTS chat_calls_expiration ON chat_calls(expires_at);

ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_send_key text NOT NULL DEFAULT 'enter'
  CHECK (chat_send_key IN ('enter','space','space-enter'));

CREATE TABLE IF NOT EXISTS chat_rooms (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  group_id integer NOT NULL,
  creator_id integer NOT NULL REFERENCES users(id),
  group_call boolean NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '12 hours'
);
CREATE TABLE IF NOT EXISTS chat_room_members (
  room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id),
  state text NOT NULL CHECK (state IN ('invited','joined','left')),
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id,user_id)
);
CREATE INDEX IF NOT EXISTS chat_room_members_user ON chat_room_members(user_id);
CREATE TABLE IF NOT EXISTS chat_room_signals (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,
  sender_id integer NOT NULL,
  recipient_id integer NOT NULL,
  payload jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_room_signals_recipient ON chat_room_signals(room_id,recipient_id,id);

ALTER TABLE chat_attachments ADD COLUMN IF NOT EXISTS duration_ms integer;

ALTER TABLE chat_rooms ADD COLUMN IF NOT EXISTS audio_only boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS chat_direct_threads (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_low integer NOT NULL REFERENCES users(id),
  user_high integer NOT NULL REFERENCES users(id),
  UNIQUE (user_low,user_high),
  CHECK (user_low<user_high)
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid='chat_messages'::regclass AND conname='chat_messages_scope_check') THEN
    ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_check;
    ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_scope_check
      CHECK ((kind='group' AND group_id=0) OR (kind IN ('branch','project','direct') AND group_id>0));
  END IF;
END
$$;
