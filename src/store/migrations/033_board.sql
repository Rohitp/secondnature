ALTER TABLE plan_notes ADD COLUMN session TEXT;
ALTER TABLE plan_notes ADD COLUMN options TEXT;
ALTER TABLE plan_notes ADD COLUMN tool TEXT;
ALTER TABLE plan_notes ADD COLUMN worktree TEXT;

CREATE TABLE answers (
  id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, branch TEXT NOT NULL, who TEXT NOT NULL,
  session TEXT, question TEXT NOT NULL, question_at TEXT, text TEXT NOT NULL,
  created_at TEXT NOT NULL, delivered_at TEXT, delivered_via TEXT,
  UNIQUE(repo_id, branch, who, question_at)
);
CREATE INDEX answers_pending ON answers(session, repo_id, branch, who COLLATE NOCASE) WHERE delivered_at IS NULL;
CREATE INDEX files_by_session ON session_files(session);
CREATE INDEX runs_by_end ON runs(ended_at);
CREATE INDEX queries_session_time ON agent_queries(session, ts);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, branch TEXT NOT NULL, title TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('claimed','open','done')), holder TEXT, holder_session TEXT,
  worktree TEXT, claimed_at TEXT, last_note_at TEXT, done_at TEXT, created_at TEXT NOT NULL,
  UNIQUE(repo_id, branch, title)
);
CREATE TABLE task_notes (
  task_id TEXT NOT NULL REFERENCES tasks(id), who TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX task_thread ON task_notes(task_id, at);
