# Lyrics Helper

A personal lyrics knowledge base with Spotify integration. Users search tracks, save songs, edit and time lyrics line by line, annotate lines, tag songs, build collections and look at personal analytics. Songs and their lyrics are shared between all users of an instance; notes, annotations, favorites and tags are per user.

It is a self-hosted, closed application: there is no public sign-up. Accounts are created by an admin.

Lyrics are fetched from [LRCLib](https://lrclib.net/). Thanks to them.

## Contents

- [Status](#status)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Commands](#commands)
- [Tests](#tests)
- [Docker Compose](#docker-compose)
- [Deployment](#deployment)
- [Integrations](#integrations)
- [Plans and design notes](#plans-and-design-notes)

## Status

In active use and development. Implemented and wired into the app:

- Login with email/password (JWT), admin-managed accounts, forced password change on first login
- Spotify OAuth connection, current track, player controls (play, pause, next, previous, seek), library and playlist import, play history
- Shared `Song` entities with structured, versioned lyrics (lines, sections, timestamps), automatic lyrics fetch from LRCLib, translations, music video suggestions
- Per-user line annotations, song notes, tags, favorites, collections
- Search, search history, analytics, timeline, weekly digest
- In-app bug reports and feature requests with voting
- Personal API tokens, the vizzy integration (takes inbox) and the Tikky Takka sync endpoint (see [Integrations](#integrations))

Known gaps:

- Automated tests cover only part of the backend (see [Tests](#tests)); the frontend has none.
- `backend/src/lyrics/` and `backend/src/library/` are still in the tree but are not registered in `app.module.ts`, so their routes are not served.
- `docker-compose.yml` references `Dockerfile`, the files are named `dockerfile` (see [Docker Compose](#docker-compose)).

## Tech stack

| Layer | Tech |
|---|---|
| Backend | NestJS 11, Prisma 7, PostgreSQL 15 |
| Frontend | React 19, Vite 7, Tailwind CSS 4, Zustand, React Query 5, React Router 7 |
| Auth | JWT via `@nestjs/jwt` + `passport-jwt`, passwords hashed with bcryptjs |
| Queue | BullMQ + Redis (optional, see below) |
| Scheduler | `@nestjs/schedule` (weekly digest, lyrics fetch retries, Tikky cleanup) |
| External APIs | Spotify Web API, LRCLib, optional DeepL / MyMemory (translation), optional YouTube Data API |

## Architecture

```
new-helper/
├── package.json             root scripts: run backend + frontend together, feedback tooling
├── docker-compose.yml       PostgreSQL, Redis, backend, frontend
├── scripts/feedback.mjs     pulls bug reports / wishes from a deployed instance
├── backend/                 NestJS API (port 3001)
│   ├── prisma/
│   │   ├── schema.prisma    database schema (source of truth)
│   │   └── migrations/
│   ├── scripts/             one-off scripts (password reset, data backfills)
│   ├── test/                e2e test config
│   └── src/
│       ├── main.ts          bootstrap: JWT_SECRET check, CORS, validation pipe
│       ├── app.module.ts    registers all modules
│       ├── auth/            login, JWT strategy and guards, admin guard
│       ├── users/           settings, admin user management, owner account bootstrap
│       ├── spotify/         OAuth, player, library import, play history
│       ├── songs/           shared Song entities, annotations, notes, video suggestions
│       ├── song-lyrics/     shared structured lyrics, versions, translations
│       ├── song-tags/       tags per song
│       ├── song-notes/      per-user song notes
│       ├── line-annotations/ per-line annotations (used by songs/)
│       ├── saved-lyrics/    a user's saved songs and favorites
│       ├── lyrics-fetch/    LRCLib client, BullMQ queue and worker
│       ├── collections/     song collections
│       ├── search/          cross-entity search
│       ├── search-history/  Spotify search history
│       ├── analytics/       personal and global analytics
│       ├── digest/          weekly digest (cron)
│       ├── feature-requests/ bugs and feature wishes
│       ├── integrations/    API tokens, vizzy endpoints, feedback export
│       ├── lyrics-takes/    takes received from vizzy
│       ├── tikky-sync/      sync endpoint for Tikky Takka
│       ├── prisma/          PrismaService
│       ├── common/          global exception filter
│       ├── lyrics/          legacy, not registered in app.module.ts
│       └── library/         not registered in app.module.ts
└── frontend/                React single-page app (Vite dev server, port 5173)
    └── src/
        ├── App.tsx          router
        ├── pages/           one file per route
        ├── components/      shared UI
        ├── hooks/           custom hooks
        ├── stores/          Zustand stores
        ├── services/api.ts  Axios instance
        └── types/           shared TypeScript types
```

How the parts talk to each other:

- The frontend calls the backend REST API at `VITE_API_URL` and sends the JWT as a bearer token. Almost every backend route is behind `JwtAuthGuard`.
- The backend stores everything in PostgreSQL through Prisma. Main models: `User`, `SpotifyToken`, `Song`, `SongLyrics` (with `LyricsLine`, `LyricsSection`, `LyricsVersion`, `LyricsTranslation`), `SavedLyric`, `LineAnnotation`, `SongTag`, `SongNote`, `Collection`, `PlayHistory`, `Digest`, `FeatureRequest`, `ApiToken`, `LyricsTake`, `IntegrationEvent`, `TikkyList`, `TikkyRecord`. See [backend/prisma/schema.prisma](backend/prisma/schema.prisma) for the full list.
- Lyrics fetches go through a BullMQ queue when Redis is reachable. Without Redis they run in-process, so Redis is optional.
- Exceptions to JWT auth: `GET /health`, `POST /auth/login`, the Spotify OAuth callback, the `integrations/vizzy` and `integrations/feedback` routes (personal API token) and `tikky/v1` (API token or list token, rate limited).

Frontend routes: `/login`, `/set-password`, `/dashboard`, `/discover`, `/favorites`, `/songs/:id`, `/collections`, `/collections/:id`, `/analytics`, `/timeline`, `/inbox`, `/library`, `/settings`, `/admin`.

## Quick start

### Prerequisites

- Node.js and npm. No version is pinned in the repo; the Dockerfiles build with Node 22 (backend) and Node 24 (frontend).
- PostgreSQL 15. Docker is the easiest way to get it (see below).
- Redis (optional).
- A Spotify app from the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) with the redirect URI `http://localhost:3001/spotify/callback` (or whatever you set as `SPOTIFY_REDIRECT_URI`).

### 1. Install dependencies

There are three separate npm projects (no workspaces):

```bash
npm install
npm --prefix backend install
npm --prefix frontend install
```

### 2. Start PostgreSQL (and Redis)

With Docker, start only the two infrastructure services from the compose file:

```bash
docker compose up -d database redis
```

With the compose defaults this gives a database `spotify_helper` with user `postgres` / password `postgres` on port 5432, and Redis on port 6379.

### 3. Configure

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Edit `backend/.env`. At minimum:

- `DATABASE_URL` — the example value has no credentials. For the compose database above: `postgresql://postgres:postgres@localhost:5432/spotify_helper`
- `JWT_SECRET` — at least 32 characters. The backend refuses to start with a shorter one, and the placeholder in `.env.example` is too short.
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI` — from your Spotify app.
- `ADMIN_EMAIL` — your login. Without it no account is created and nobody can log in to a fresh database.

All variables are described under [Configuration](#configuration).

### 4. Set up the database

```bash
cd backend
npx prisma migrate dev
npx prisma generate
```

The Prisma CLI takes the connection from the `DATABASE_URL` environment variable ([backend/prisma.config.ts](backend/prisma.config.ts)). If the variable is not set in the environment of the command, it falls back to `postgresql://postgres:postgres@localhost:5433/spotify-db`, which does not match the compose database. If the migration tries to reach that address, export `DATABASE_URL` in your shell first.

### 5. Start

From the repo root:

```bash
npm run dev
```

This starts the backend (`nest start --watch`, http://localhost:3001) and the frontend (`vite`, http://localhost:5173) together. To start them separately use `npm run dev:backend` and `npm run dev:frontend`.

### 6. First login

Registration is closed. On every start the backend makes sure that the account from `ADMIN_EMAIL` exists, is active and is an admin.

- If `ADMIN_INITIAL_PASSWORD` is set, that is the first password.
- If it is empty, a password is generated and printed once to the backend log when the account is created.

Either way the password has to be changed on first login. Further accounts are created by an admin at `/admin`. After logging in, connect Spotify from the app.

If nobody can log in anymore, reset a password from the command line:

```bash
cd backend
npm run user:reset -- <email> [password]
```

## Configuration

Never commit `.env` files. Only the `.env.example` files are tracked.

### Backend — `backend/.env`

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | Signing key for login tokens, at least 32 characters |
| `JWT_EXPIRES_IN` | no | Token lifetime, default `7d` |
| `SPOTIFY_CLIENT_ID` | yes | Client id of your Spotify app |
| `SPOTIFY_CLIENT_SECRET` | yes | Client secret of your Spotify app |
| `SPOTIFY_REDIRECT_URI` | yes | OAuth callback, must match the Spotify app settings; locally `http://localhost:3001/spotify/callback` |
| `ADMIN_EMAIL` | in practice yes | Owner account, created and repaired to admin + active on every start. It cannot be demoted, deactivated or deleted in the admin UI |
| `ADMIN_INITIAL_PASSWORD` | no | First password of the owner account; empty means one is generated and logged |
| `REDIS_URL` | no | Redis connection URL; takes precedence over the three variables below |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` | no | Redis connection, defaults `localhost` / `6379`. Without a reachable Redis, lyrics are fetched in-process |
| `PORT` | no | Backend port, default `3001` |
| `NODE_ENV` | no | `production` switches CORS from the local dev origins to `FRONTEND_URL` + `TIKKY_ORIGINS` |
| `FRONTEND_URL` | in production | The only allowed CORS origin for the frontend in production, and the target of the redirect after the Spotify callback (default `http://127.0.0.1:5173`) |
| `TIKKY_ORIGINS` | no | Comma-separated additional origins that may call `/tikky/v1` in production |
| `TRUST_PROXY` | no | Number of proxies in front of the backend, for the per-IP rate limit on `/tikky/v1` |
| `DEEPL_API_KEY` | no | Lyrics translation via DeepL; without it the keyless MyMemory API is used |
| `MYMEMORY_EMAIL` | no | Raises the MyMemory quota |
| `YOUTUBE_API_KEY` | no | Music video suggestions; without it the song page only offers a YouTube search link |

In development the allowed CORS origins are fixed in [backend/src/main.ts](backend/src/main.ts): `localhost` / `127.0.0.1` on ports 5173 and 5174, and `localhost:5180`.

### Frontend — `frontend/.env`

| Variable | Meaning |
|---|---|
| `VITE_API_URL` | Base URL of the backend, default `http://localhost:3001`. Baked into the bundle at build time |
| `VITE_SPOTIFY_CLIENT_ID` | Listed in `.env.example`, but not read anywhere in `frontend/src` |

### Feedback tooling — `.env.feedback.local`

Only needed for `npm run feedback:pull` / `feedback:status`. Copy [.env.feedback.example](.env.feedback.example) to `.env.feedback.local` and set `NH_API_URL` (backend URL of the deployed instance) and `NH_API_TOKEN` (a personal API token created in the app's settings).

## Commands

Root:

```bash
npm run dev              # backend + frontend together
npm run dev:backend      # backend only
npm run dev:frontend     # frontend only
npm run feedback:pull    # open bug reports / wishes from a deployed instance -> feedback/ (gitignored)
npm run feedback:status -- <id> DONE   # DRAFT | MUST_HAVE | WORKING_ON_IT | DONE | DECLINED (admin token)
```

Backend (`cd backend`):

```bash
npm run start:dev        # development server with watch
npm run start:debug      # same, with debugger
npm run build            # prisma generate + nest build
npm run start:prod       # prisma migrate deploy + node dist/src/main.js
npm run lint             # eslint --fix
npm run format           # prettier
npm run user:reset -- <email> [password]   # lockout recovery
npx prisma migrate dev --name <description>   # after every schema change ...
npx prisma generate                           # ... always followed by this
npx prisma studio        # database GUI
```

Frontend (`cd frontend`):

```bash
npm run dev              # Vite dev server
npm run build            # tsc -b + vite build
npm run preview          # preview the production build
npm run lint             # eslint
```

## Tests

Only the backend has tests (Jest):

```bash
cd backend
npm test                 # unit tests (src/**/*.spec.ts)
npm run test:watch
npm run test:cov
npm run test:e2e         # test/app.e2e-spec.ts
```

Spec files exist for `integrations`, `lyrics-takes`, `tikky-sync`, `spotify` (service), `lyrics-fetch` (LRCLib util) and the app controller. The other modules have no tests. The e2e test is still the NestJS starter test; it boots the full `AppModule` and therefore needs the same environment as the backend itself.

The frontend has no test setup. `npm run lint` and `npm run build` (type check) are the only checks there.

## Docker Compose

[docker-compose.yml](docker-compose.yml) defines four services:

| Service | Image / build | Host port |
|---|---|---|
| `database` | `postgres:15-alpine` | 5432 |
| `redis` | `redis:7-alpine` | 6379 |
| `backend` | build from `./backend` | 3001 |
| `frontend` | build from `./frontend`, nginx | 8080 |

Compose reads its variables from a `.env` file in the repo root (there is no example file for it): `DB_USER`, `DB_PASSWORD`, `DB_NAME` (defaults `postgres` / `postgres` / `spotify_helper`), `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `ADMIN_EMAIL`, `ADMIN_INITIAL_PASSWORD`, `FRONTEND_URL`, `TIKKY_ORIGINS`, `VITE_API_URL`. The meaning is the same as in [Configuration](#configuration). `DEEPL_API_KEY`, `MYMEMORY_EMAIL`, `YOUTUBE_API_KEY` and `TRUST_PROXY` are not passed to the backend container.

The backend container runs `prisma migrate deploy` and then the compiled server.

Known issue: the `backend` and `frontend` services reference `dockerfile: Dockerfile`, but the files are `backend/dockerfile` and `frontend/dockerfile`. On a case-sensitive file system the full stack build is expected to fail until one of the two is renamed. Starting only `database` and `redis` is not affected.

## Deployment

The app is set up for Railway: [backend/railway.json](backend/railway.json) and [frontend/railway.json](frontend/railway.json) build from the `dockerfile` in the respective folder and use `/health` as health check. `REDIS_URL` can reference Railway's Redis service. In production set `NODE_ENV=production` and `FRONTEND_URL`, otherwise no CORS origin is allowed.

`Dockerfile.backend` and `Dockerfile.frontend` in the repo root are older variants and are not referenced by the compose file or the Railway configs.

## Integrations

### Personal API tokens

Users create tokens (`nh_…`) in the app's settings. Only the SHA-256 hash is stored. External tools send the token as `Authorization: Bearer <token>`. Code: [backend/src/integrations/](backend/src/integrations/).

### vizzy

vizzy is a separate visualizer project that talks to this backend with a personal API token:

- `GET /integrations/vizzy/ping`
- `GET /integrations/vizzy/song` — song lookup, returns the timed lyric lines
- `POST /integrations/vizzy/takes` — sends a "take": what vizzy heard while a song played, as rough lyrics with song times

Takes are stored per user next to the song (`LyricsTake`) and never change the shared lyrics on their own. Users go through them in the inbox (`/inbox`); `/inbox/sync` shows a log of the calls vizzy made (`IntegrationEvent`). The JWT-protected side for the frontend is in [backend/src/lyrics-takes/](backend/src/lyrics-takes/).

### Tikky Takka

Tikky Takka is a separate app. [backend/src/tikky-sync/](backend/src/tikky-sync/) gives it a storage endpoint for encrypted records of shared lists under `/tikky/v1/lists`. The server stores ciphertext only and does not merge anything. List owners authenticate with a personal API token, list members with a list token; there is no JWT on these routes, and they are rate limited. Design: [TIKKY_SYNC_PLAN.md](TIKKY_SYNC_PLAN.md).

### Feedback export

`GET /integrations/feedback` and `PATCH /integrations/feedback/:id/status` expose the in-app bug reports and feature wishes to `scripts/feedback.mjs` (see [Commands](#commands)).

## Plans and design notes

These files in the repo root are planning documents, partly in German. They describe intentions at the time of writing and are not kept in sync with the code.

| File | Content | State in the code |
|---|---|---|
| [product_vision.md](product_vision.md) | Product vision and high-level feature roadmap | Background document |
| [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) | Feature-by-feature plan derived from the vision (February 2026) | Partly implemented: structured lyrics, annotations, search, collections, analytics, timeline and digest exist; the status table in the file is outdated. No AI-related code was found |
| [REFACTORING_SHARED_LYRICS.md](REFACTORING_SHARED_LYRICS.md) | Move from per-user lyrics to shared `Song` / `SongLyrics` | Implemented (`songs/`, `song-lyrics/`); the legacy `lyrics/` module and the `Lyrics` model are still present |
| [TIKKY_SYNC_PLAN.md](TIKKY_SYNC_PLAN.md) | Sync endpoint for Tikky Takka | Implemented (`backend/src/tikky-sync/`); the file's own status line still says nothing is built |
| [APPLE_MUSIC_PLAN.md](APPLE_MUSIC_PLAN.md) | Apple Music as a second provider | Not implemented |
| [HITSTER_PLAN.md](HITSTER_PLAN.md) | Server-side variant of a Hitster music quiz inside this backend | Not implemented |

Conventions for working on the code are in [CLAUDE.md](CLAUDE.md), [backend/CLAUDE.md](backend/CLAUDE.md) and [frontend/CLAUDE.md](frontend/CLAUDE.md).
