ALTER TABLE lessons ADD COLUMN added_by TEXT;
ALTER TABLE lessons ADD COLUMN checked_at TEXT;
ALTER TABLE lessons ADD COLUMN agent_name TEXT;
ALTER TABLE lessons ADD COLUMN requested_when TEXT;
CREATE INDEX agent_lessons ON lessons(repo_id,created_at) WHERE added_by='agent' AND status='live';

CREATE TABLE records (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  branch TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('decision','correction','incident','question','answer')),
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  quote TEXT,
  who TEXT NOT NULL,
  tool TEXT NOT NULL,
  session TEXT,
  applies_to_roles TEXT,
  scope TEXT NOT NULL DEFAULT 'branch' CHECK(scope IN ('branch','repo')),
  created_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX recent_records ON records(repo_id,created_at DESC) WHERE removed_at IS NULL;
