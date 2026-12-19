-- The current note still drives presence and answers. Keep earlier steps for the board.
CREATE TABLE earlier_notes AS
  SELECT repo_id,branch,who,state,text,at,session,tool FROM plan_notes WHERE 0;
CREATE INDEX earlier_notes_at ON earlier_notes(at);
CREATE TRIGGER keep_previous_note BEFORE INSERT ON plan_notes BEGIN
  INSERT INTO earlier_notes
    SELECT repo_id,branch,who,state,text,at,session,tool FROM plan_notes
    WHERE repo_id=NEW.repo_id AND branch=NEW.branch AND who=NEW.who;
END;
CREATE VIEW posted_notes AS
  SELECT repo_id,branch,who,state,text,at,session,tool FROM plan_notes
  UNION ALL SELECT * FROM earlier_notes;
