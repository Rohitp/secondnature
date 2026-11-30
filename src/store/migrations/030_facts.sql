-- Facts are not lessons. A note ("noticed", "explained", "unanswered": how this project works, where things
-- live) is kept as a fact: searchable by agents and by Ask, never waiting for review. SQLite can't change a
-- CHECK in place, so the table is rebuilt with 'fact' allowed, and the notes waiting for review move over.
-- Kept (live) notes stay as they are.
PRAGMA foreign_keys=OFF;
CREATE TABLE lessons_new (
  id TEXT PRIMARY KEY,
  repo_id TEXT REFERENCES repos(id),
  scope TEXT NOT NULL CHECK (scope IN ('repo','global')),
  text TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('own_words','inferred','manual')),
  signal TEXT,
  status TEXT NOT NULL CHECK (status IN ('proposed','live','rejected','retired','fact')),
  sessions INTEGER NOT NULL DEFAULT 0,
  last_seen TEXT,
  reviewed_at TEXT,
  first_shown_at TEXT,
  news_to_engineer INTEGER,
  edited_by_person INTEGER NOT NULL DEFAULT 0,
  always_on INTEGER NOT NULL DEFAULT 0,
  embedding F32_BLOB(384),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  suggested_scope TEXT,
  kind TEXT NOT NULL DEFAULT 'rule',
  suggested_keywords TEXT,
  plain TEXT,
  off INTEGER NOT NULL DEFAULT 0,
  wasted_tokens INTEGER,
  why TEXT,
  role TEXT
);
INSERT INTO lessons_new (id,repo_id,scope,text,source,signal,status,sessions,last_seen,reviewed_at,first_shown_at,news_to_engineer,edited_by_person,always_on,embedding,created_at,updated_at,suggested_scope,kind,suggested_keywords,plain,off,wasted_tokens,why,role)
  SELECT id,repo_id,scope,text,source,signal,status,sessions,last_seen,reviewed_at,first_shown_at,news_to_engineer,edited_by_person,always_on,embedding,created_at,updated_at,suggested_scope,kind,suggested_keywords,plain,off,wasted_tokens,why,role FROM lessons;
DROP TABLE lessons;
ALTER TABLE lessons_new RENAME TO lessons;
CREATE INDEX lessons_repo_status ON lessons (repo_id, status);
UPDATE lessons SET status='fact', updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status='proposed' AND kind='note';
