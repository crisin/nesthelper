# Lyrics Helper — Frontend

React 19 single-page app built with Vite 7, Tailwind CSS 4, Zustand, React Query 5 and React Router 7. The UI language is German.

Project overview and full setup are in the [root README](../README.md). This file only lists what is specific to this folder.

## Setup

```bash
npm install
cp .env.example .env
npm run dev
```

The dev server runs on the Vite default, http://localhost:5173. The backend only accepts browser requests from `localhost` / `127.0.0.1` on ports 5173 and 5174 in development (see `backend/src/main.ts`).

## Environment

| Variable | Meaning |
|---|---|
| `VITE_API_URL` | Base URL of the backend, default `http://localhost:3001`. Read in [src/services/api.ts](src/services/api.ts) and baked into the bundle at build time |
| `VITE_SPOTIFY_CLIENT_ID` | Present in `.env.example`, not read anywhere in `src/` |

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` | `tsc -b` + `vite build` |
| `npm run preview` | Serves the production build locally |
| `npm run lint` | ESLint |

There is no test setup in this folder.

## Structure

```
src/
├── App.tsx          router (all routes)
├── main.tsx         React entry, QueryClient
├── pages/           one file per route
├── components/      shared UI
├── hooks/           custom hooks
├── stores/          Zustand stores (auth, settings)
├── services/api.ts  Axios instance
├── lib/             helpers (formatting, takes, query state)
├── contexts/
├── types/           shared TypeScript types
└── index.css        Tailwind, design tokens, keyframes
```

## Further reading

- Conventions, React Query key registry, component notes: [CLAUDE.md](CLAUDE.md)
- Docker image (nginx): [dockerfile](dockerfile), [nginx.conf](nginx.conf); Railway config: [railway.json](railway.json)
