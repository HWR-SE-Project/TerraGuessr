-- Enforce the R18 invariant at the database level: GameResult only archives
-- completed rounds for authenticated accounts (guests are never archived and
-- user deletion cascades via ON DELETE CASCADE).
-- Defensive cleanup in case any historical row with a NULL userId remains.
DELETE FROM "GameResult" WHERE "userId" IS NULL;

ALTER TABLE "GameResult" ALTER COLUMN "userId" SET NOT NULL;
