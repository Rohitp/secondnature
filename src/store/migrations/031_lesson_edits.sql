-- Merge on arrival: a new suggestion that adds a detail to a kept lesson becomes a proposed edit to that lesson,
-- shown as a before and after, instead of a new card. At most one edit waits per lesson; later ones replace its wording.
CREATE TABLE lesson_edits (
  id TEXT PRIMARY KEY,
  lesson_id TEXT NOT NULL REFERENCES lessons(id),
  text TEXT NOT NULL,
  why TEXT,
  quotes TEXT NOT NULL DEFAULT '[]',
  by TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('waiting','applied','dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX lesson_edits_lesson ON lesson_edits (lesson_id, status);
