-- Data-preserving rename of legacy Street View table, column, constraint, and
-- index identifiers to the Solo* / locationId domain naming convention.
-- All statements perform in-place PostgreSQL metadata renames without dropping
-- any tables, columns, or rows.

-- 1. Rename tables
ALTER TABLE "StreetGame" RENAME TO "SoloGame";
ALTER TABLE "StreetRound" RENAME TO "SoloRound";
ALTER TABLE "StreetRoundAttempt" RENAME TO "SoloRoundAttempt";

-- 2. Rename columns
ALTER TABLE "SoloGame" RENAME COLUMN "nextPanoId" TO "nextLocationId";
ALTER TABLE "SoloRound" RENAME COLUMN "panoId" TO "locationId";
ALTER TABLE "LobbyRound" RENAME COLUMN "panoId" TO "locationId";

-- 3. Rename primary key and foreign key constraints
ALTER TABLE "SoloGame" RENAME CONSTRAINT "StreetGame_pkey" TO "SoloGame_pkey";
ALTER TABLE "SoloGame" RENAME CONSTRAINT "StreetGame_ownerUserId_fkey" TO "SoloGame_ownerUserId_fkey";

ALTER TABLE "SoloRound" RENAME CONSTRAINT "StreetRound_pkey" TO "SoloRound_pkey";
ALTER TABLE "SoloRound" RENAME CONSTRAINT "StreetRound_gameId_fkey" TO "SoloRound_gameId_fkey";

ALTER TABLE "SoloRoundAttempt" RENAME CONSTRAINT "StreetRoundAttempt_pkey" TO "SoloRoundAttempt_pkey";
ALTER TABLE "SoloRoundAttempt" RENAME CONSTRAINT "StreetRoundAttempt_roundId_fkey" TO "SoloRoundAttempt_roundId_fkey";

-- 4. Rename secondary and unique indexes
ALTER INDEX "StreetGame_expiresAt_idx" RENAME TO "SoloGame_expiresAt_idx";
ALTER INDEX "StreetGame_ownerUserId_idx" RENAME TO "SoloGame_ownerUserId_idx";

ALTER INDEX "StreetRound_gameId_number_key" RENAME TO "SoloRound_gameId_number_key";
ALTER INDEX "StreetRound_endsAt_idx" RENAME TO "SoloRound_endsAt_idx";

ALTER INDEX "StreetRoundAttempt_roundId_attemptNumber_key" RENAME TO "SoloRoundAttempt_roundId_attemptNumber_key";
