-- A report looks up deliveries and wording history for each kept lesson.
CREATE INDEX deliveries_lesson_outcome ON deliveries(lesson_id, session, ts, tool) WHERE outcome='sent';
CREATE INDEX versions_lesson_time ON lesson_versions(lesson_id, changed_at);
CREATE INDEX triggers_lesson ON triggers(lesson_id);

-- The CLI and agents can change lessons while the web server is running.
INSERT INTO meta VALUES ('lesson_revision','0');
CREATE TRIGGER report_insert AFTER INSERT ON lessons BEGIN
  UPDATE meta SET value=value+1 WHERE key='lesson_revision';
END;
CREATE TRIGGER report_update AFTER UPDATE OF text,status,off,checked_at,reviewed_at,repo_id,scope,always_on ON lessons BEGIN
  UPDATE meta SET value=value+1 WHERE key='lesson_revision';
END;
CREATE TRIGGER report_delete AFTER DELETE ON lessons BEGIN
  UPDATE meta SET value=value+1 WHERE key='lesson_revision';
END;
