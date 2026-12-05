# Lyrics Helper — Backend

NestJS 11 API with Prisma 7 on PostgreSQL. Listens on port 3001 by default.

Project overview, setup, all environment variables and the integration endpoints are described in the [root README](../README.md). This file only lists what is specific to this folder.

## Setup

```bash
npm install
cp .env.example .env        # then edit, see ../README.md#configuration
npx prisma migrate dev
npx prisma generate
npm run start:dev
```

The server refuses to start if `JWT_SECRET` is missing or shorter than 32 characters. Without `ADMIN_EMAIL` no account is created; registration is closed.

## Scripts

| Script | What it does |
|---|---|
| `npm run start:dev` | `nest start --watch` |
| `npm run start:debug` | watch mode with debugger |
| `npm run start` | `nest start` |
| `npm run build` | `prisma generate` + `nest build` |
| `npm run start:prod` | `prisma migrate deploy` + `node dist/src/main.js` |
| `npm run lint` | ESLint with `--fix` |
| `npm run format` | Prettier on `src/` and `test/` |
| `npm run user:reset -- <email> [password]` | Sets a temporary password for one account (lockout recovery) |
| `npm test` | Jest unit tests (`src/**/*.spec.ts`) |
| `npm run test:watch`, `test:cov`, `test:debug` | Jest variants |
| `npm run test:e2e` | Jest with `test/jest-e2e.json` |

## Database

- Schema: [prisma/schema.prisma](prisma/schema.prisma), migrations in [prisma/migrations/](prisma/migrations/).
- After every schema change: `npx prisma migrate dev --name <snake_case_description>`, then `npx prisma generate`.
- The Prisma CLI reads `DATABASE_URL` from the environment ([prisma.config.ts](prisma.config.ts)) and falls back to `postgresql://postgres:postgres@localhost:5433/spotify-db` when it is not set.

## One-off scripts

In [scripts/](scripts/), run with `npx ts-node scripts/<file>`:

- `reset-password.ts` — behind `npm run user:reset`
- `backfill-lyrics.ts` — converted plain-text lyrics of saved songs into structured lines (historic data migration)
- `migrate-shared-lyrics.ts` — moved per-user lyrics to the shared `Song` / `SongLyrics` model (historic data migration)

## Tests

Spec files exist for `integrations`, `lyrics-takes`, `tikky-sync`, `spotify` (service), `lyrics-fetch` (LRCLib util) and the app controller. Other modules are untested. `test/app.e2e-spec.ts` is the unchanged NestJS starter test and boots the full `AppModule`, so it needs a working environment (database, `JWT`/Spotify variables).

## Further reading

- Module-to-route map, auth rules, Prisma patterns: [CLAUDE.md](CLAUDE.md)
- Docker image: [dockerfile](dockerfile); Railway config: [railway.json](railway.json)
