# TerraGuessr — Frontend Architecture

React 19 + TypeScript 7.0.2 + Vite SPA communicating with the Fastify +
PostgreSQL backend over HTTP via a single typed service boundary.

## Principles

- **One design system.** Tailwind CSS v4 + a small set of tokens (`src/styles/index.css`).
- **Shared UI primitives.** Reusable controls in `src/components/ui`.
- **Page-level state ownership.** Global state is limited to small `useSyncExternalStore` stores in `src/state`.
- **A single service boundary.** Pages never import HTTP clients or mocks directly — only `src/services`.
- **No framework sprawl.** React + TypeScript + Vite + Tailwind + React Router +
  Framer Motion + React Three Fiber + Leaflet. No Redux/Zustand/React Query.

## Layout

```
frontend/src/
  main.tsx                    entry, router (createBrowserRouter), RootErrorBoundary
  styles/index.css            Tailwind v4 theme + design tokens + shared surfaces
  lib/
    contracts.ts              types mirrored from backend routes/contracts
    format.ts                 distance, scoring (R10), formatting
    geodesic.ts               great-circle interpolation and coordinate normalization
    difficulty.ts             difficulty presentation + rules
    rounds.ts                 shared round-count helpers
    playerName.ts             display-name normalization helpers
    lobby.ts                  lobby join-code formatting
    motion.ts                 shared motion variants
    preloadRecovery.ts        Vite chunk-preload recovery on deploy skew
    store.ts                  tiny useSyncExternalStore store with storage persistence
  services/
    index.ts                  service boundary (wired to services/http/*)
    http/                     HTTP clients (client, auth, singleplayer, lobbies, stats)
    mock/                     in-memory mock services + fixtures for unit tests
  state/
    session.ts                current user + auth actions
    preferences.ts            audio/language/fullscreen (localStorage for guests, synced for accounts)
    avatar.ts                 avatar config (localStorage for guests, synced for accounts)
    game.ts                   active solo credentials (sessionStorage) + initial handoff
    lobby.ts                  active lobby membership (localStorage)
    gameRules.ts              cached /api/game-rules catalog
    singleplayerWarmup.ts     Round 1 warm-pool trigger
  components/
    ui/                       Button, Dialog, Dropdown, Form, Icon, Logo, SettingsCard
    layout/                   Header, SiteLayout, GameLayout, ErrorFallback
    game/                     RoundStage, GuessMap, GuessPanel, GeographicIntelligence,
                              DifficultyPicker, CandidateList, RoundCountStepper,
                              RoundResultDetails, PlayerBadge, Timer, TopHud
  scene/                      R3F: Planet, Character, HomeScene, AvatarPreview,
                              CosmicBackground, avatar, diorama/ (3D biome dioramas)
  pages/                      home, auth, account, singleplayer, multiplayer, stats,
                              settings, avatar, how-to-play, privacy
  assets/                     GLB models, earth fallback image, Google logo
```

## Routing

```
/                          home (3D planet + explorer hero)
/singleplayer              singleplayer setup (difficulty, fixed rounds 3–10 or endless)
/singleplayer/play         immersive singleplayer game (GameLayout, no chrome)
/multiplayer               create / join lobby hub
/lobby/:code               waiting room
/lobby/:code/play          immersive multiplayer match (GameLayout, no chrome)
/stats                     signed-in statistics & 6-month match history
/settings                  game preferences
/account                   account profile, email change, password, deletion
/avatar                    avatar editor (3D preview)
/how-to-play               learning hub
/how-to-play/tutorial      2-round interactive tutorial (GameLayout, manual only)
/how-to-play/guide         Ultimate Field Guide
/privacy                   data-usage & privacy overview
/auth, /reset-password, /verify-email, /confirm-email-change
```

`SiteLayout` renders the cosmic background + header + page transition for normal
pages; `GameLayout` is full-screen with no chrome for active gameplay and the
interactive tutorial. The `/verify-email`, `/reset-password`, and
`/confirm-email-change` paths match the URLs the backend embeds in emails.

## Client state persistence

- **Singleplayer session (`src/state/game.ts`):** active solo credentials (`id`
  and `playerToken`) are persisted in tab-scoped `sessionStorage` under
  `terraguessr.solo.session.v1`, allowing page reloads to resume an active solo
  game without two open tabs overwriting each other. An ephemeral in-memory
  handoff carries the initial session from `POST /api/singleplayer/games` so
  Round 1 starts without an extra fetch.
- **Lobby membership (`src/state/lobby.ts`):** persisted in `localStorage` under
  `terraguessr.lobby.session.v1` with cross-tab synchronization.
- **Guest preferences & avatar (`src/state/preferences.ts`, `src/state/avatar.ts`):**
  persisted in `localStorage` (`terraguessr.preferences.guest.v1`,
  `terraguessr.avatar.guest.v1`) for guests and synced to the user's account via
  the backend when signed in.

## Service boundary

`src/services/index.ts` exports a single `api` object backed by
`src/services/http/*`. Every page calls `api.auth.*`, `api.singleplayer.*`,
`api.lobby.*`, `api.stats.*`, or `api.gameRules()` using the shared contracts in
`src/lib/contracts.ts`:

| Client module | Backend route module |
| --- | --- |
| `api.auth.*` | `backend/src/modules/auth/routes.ts` |
| `api.singleplayer.*` | `backend/src/modules/singleplayer/routes.ts` |
| `api.lobby.*` | `backend/src/modules/lobbies/routes.ts` |
| `api.stats.*` | `backend/src/modules/statistics/routes.ts` (`/api/me/statistics`), `backend/src/modules/results/routes.ts` (`/api/me/results`) |
| `api.gameRules()` | `GET /api/game-rules` (`backend/src/app.ts`) |

In-memory mocks under `src/services/mock/*` are retained for unit tests only.

## 3D scenes

The home hero and avatar editor reuse the shipped GLB assets
(`earth-origami.glb`, `puppet-kid.glb`). `Planet.tsx` merges the origami earth's
~214 facets into one draw call per material (7 total) for performance; `avatar.ts`
tints the character's body parts by injecting a small uniform into each
material's shader. The explorer's idle animation and cursor head-tracking come
from `useAnimations` + `useHeadTracking`. Gameplay rounds render procedural
3D low-poly biome dioramas (`src/scene/diorama/`) inside `RoundStage` driven by
server-supplied weather and elevation descriptors. Everything honours
`prefers-reduced-motion` and falls back cleanly when WebGL is absent.

## Verification

- `npm run typecheck` — TypeScript 7.0.2 (`tsc -b`, strict)
- `npm run lint` — Oxlint
- `npm test` — Vitest 5.1.2 unit/component tests
- `npm run build` — production build (`tsc -b && vite build`)
- `npm run test:e2e` (from repo root) — Playwright full-stack E2E suite against `docker-compose.test.yml` (with `fake-weather`)
