# backend/prisma

This directory holds the authoritative PostgreSQL Prisma schema
([schema.prisma](schema.prisma)) and its committed SQL migrations under
`migrations/`.

## Schema overview

- **Enums:** `Difficulty`, `GameMode`, `LobbyStatus`
- **Account & Auth models:** `User`, `AuthSession`, `PasswordResetToken`,
  `EmailVerificationToken`, `EmailChangeRequest`, `UserPreference`
- **Multiplayer models:** `Lobby`, `LobbyMember`, `LobbyRound`,
  `LobbyRoundAttempt`, `LobbyRoundResult`, `LobbyRoundMemberState`
- **Singleplayer models:** `SoloGame`, `SoloRound`, `SoloRoundAttempt`
- **Durable history model (R18):** `GameResult`

## Migrations

All schema migrations are committed under `backend/prisma/migrations/` and
applied against PostgreSQL via:

```sh
npm run db:init --prefix backend   # runs `prisma migrate deploy`
```

In production, `.github/workflows/ci.yml` executes `npm run db:init`
synchronously against Neon before triggering a Render backend deploy; local and
test Docker Compose stacks run `npx prisma migrate deploy` on container startup.

## Retention & account deletion

- **R18 durable archive (`GameResult`):** stores completed solo and multiplayer
  rounds for signed-in users (`userId` is non-null with `onDelete: Cascade` and
  has no foreign key to `SoloGame`/`Lobby`, so session expiry never drops
  history). Active accounts' rows are purged automatically after 6 months by
  `backend/src/scheduler/purge.ts`.
- **Account deletion:** deleting a `User` immediately cascades `AuthSession`,
  `PasswordResetToken`, `EmailVerificationToken`, `EmailChangeRequest`,
  `UserPreference`, and `GameResult` rows, while setting `SoloGame.ownerUserId`
  and `LobbyMember.userId` to `null` (`onDelete: SetNull`).
- **Domain naming alignment:** migration
  `20261205233500_rename_solo_schema_and_location_id` performs in-place
  data-preserving renames to the current `SoloGame` / `SoloRound` /
  `SoloRoundAttempt` tables and `locationId` / `nextLocationId` columns.
