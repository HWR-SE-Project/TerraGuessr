# TerraGuessr frontend

React 19 + TypeScript 7.0.2 + Vite SPA, routed with `react-router-dom`. See the
repo root [README.md](../README.md) for the overall project, environment
variables, and how to run the backend this talks to.

See [ARCHITECTURE.md](ARCHITECTURE.md) for module ownership, routing, UI,
state persistence, API access, and 3D rendering.

## Commands

```sh
npm install
npm run dev        # http://localhost:8080, proxies /api to the local backend
npm run typecheck  # tsc -b (TypeScript 7.0.2)
npm run build      # tsc -b && vite build
npm run lint       # oxlint
npm test           # vitest run (Vitest 5.1.2)
npm run preview    # preview a production build locally
```

## Environment

No map or weather API keys are required (Leaflet uses Esri ArcGIS tiles by
default). Copy `.env.example` to `.env.local` only if you want optional browser
overrides (`VITE_API_BASE_URL`, `VITE_MAP_TILE_URL`, `VITE_MAP_ATTRIBUTION`, or
`VITE_DEV_API_PROXY_TARGET`).

The dev server always runs at `http://localhost:8080` and proxies `/api` to
`http://localhost:<BACKEND_HOST_PORT>`, reading `BACKEND_HOST_PORT` from the
repo-root `.env` (default 3000). Change that one value if the port is taken;
`VITE_DEV_API_PROXY_TARGET` is only needed to override the target explicitly.

## Testing

Unit/component tests (`*.test.ts(x)`, co-located with source) run via
`npm test` (Vitest 5.1.2 + Testing Library + jsdom). Full end-to-end coverage
(Playwright) lives in `../e2e` and is run from the repo root.
