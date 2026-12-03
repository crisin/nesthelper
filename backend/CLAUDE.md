# Backend — Claude Code Guide

See also: [Root CLAUDE.md](../CLAUDE.md) | [Frontend CLAUDE.md](../frontend/CLAUDE.md)

## Adding a new module (standard pattern)

Files to create:
- [`src/<name>/<name>.service.ts`](src/) — business logic, inject `PrismaService`
- [`src/<name>/<name>.controller.ts`](src/) — HTTP layer, always `@UseGuards(JwtAuthGuard)`
- [`src/<name>/<name>.module.ts`](src/) — imports `AuthModule` + `PrismaModule`
- Register in [`src/app.module.ts`](src/app.module.ts)

```typescript
// Controller boilerplate
import { Controller, UseGuards, Req } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

type AuthedRequest = { user: { id: string } };

@Controller('your-resource')
@UseGuards(JwtAuthGuard)
export class YourController {
  constructor(private readonly service: YourService) {}
}
```

```typescript
// Module boilerplate
@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [YourController],
  providers: [YourService],
})
export class YourModule {}
```

## Prisma patterns

### JSON field read/write (e.g. `Song.audioFeatures` in [schema.prisma](prisma/schema.prisma))
```typescript
// Read — cast through unknown (Prisma returns JsonValue)
const features = song.audioFeatures as unknown as AudioFeatures;

// Write — cast to object
await prisma.song.update({ data: { audioFeatures: features as object } });
```

### Include pattern — define as const for type inference
```typescript
const INCLUDE = {
  user: { select: { id: true, name: true } },
  votes: { select: { userId: true } },
} satisfies Prisma.ModelInclude;

export type ModelWithMeta = Prisma.ModelGetPayload<{ include: typeof INCLUDE }>;
```

### Enums — always import from `@prisma/client`
```typescript
import { TagType, Visibility, LyricsFetchStatus, FeatureStatus } from '@prisma/client';
// Never redeclare these locally
```

### After schema changes — mandatory sequence
```bash
npx prisma migrate dev --name <snake_case_description>
npx prisma generate   # REQUIRED — updates generated TS types
```

## Auth pattern
- [`src/auth/jwt-auth.guard.ts`](src/auth/jwt-auth.guard.ts) validates Bearer token, attaches `req.user` = the `USER_SELECT` shape from [`src/users/user.select.ts`](src/users/user.select.ts) (`id`, `email`, `name`, `role`, `isActive`, `isProtected`, `mustChangePassword`, …)
- Apply at controller class level: `@UseGuards(JwtAuthGuard)`
- Access user: `@Req() req: AuthedRequest` — define `type AuthedRequest = { user: { id: string } }` in each controller file
- Admin-only routes: `@UseGuards(JwtAuthGuard, AdminGuard)` ([`src/auth/admin.guard.ts`](src/auth/admin.guard.ts))

### Things JwtAuthGuard / JwtStrategy enforce globally
Both run on every guarded route in every module — changing them changes the whole app.
- **Deactivated users** (`isActive: false`) get 401 on the next request, no waiting for token expiry
- **Password changes invalidate old tokens**: `JwtStrategy` rejects any token whose `iat` predates `User.passwordChangedAt`. Any endpoint that changes a password MUST return a fresh token or it logs the caller out
- **Forced password change**: while `mustChangePassword` is true, everything except `/auth/me`, `/auth/password` and `/auth/complete-onboarding` returns 403 with `code: 'PASSWORD_CHANGE_REQUIRED'`

### Owner account
[`UsersBootstrapService`](src/users/users-bootstrap.service.ts) runs on every boot: creates the `ADMIN_EMAIL` account if missing (password from `ADMIN_INITIAL_PASSWORD` or generated + logged once), and always repairs it to `role: ADMIN`, `isActive: true`, `isProtected: true`. A protected account cannot be demoted, deactivated, deleted, or password-reset by anyone else — it is the way back in. Lockout recovery: `npm run user:reset -- <email>`.

## What Spotify still gives us

The Web API was cut back hard for apps registered after 2024-11-27, and again in February 2026. This app's Spotify app is from 2026, so plan for development mode forever — extended quota needs 250k MAU.

**Gone:** `/audio-features`, `/audio-analysis` (so no tempo/energy/valence — `Song.audioFeatures` stays null), `/artists/{id}/related-artists`, `/recommendations`, `/artists/{id}/top-tracks`, the multi-get endpoints (`GET /tracks?ids=` and friends — it is one request per entity now), and the fields `track.popularity`, `artist.popularity`, `artist.followers`, `album.label`, `external_ids`. Artist genres are deprecated and returned empty. Search `limit` maxes out at 10.

**Still there:** `GET /tracks/{id}`, `/artists/{id}`, `/albums/{id}`, `/me/top/*`, `/me/player/recently-played`, `/me/tracks`, `/me/playlists`, and on a track: `duration_ms`, `explicit`, `track_number`, `album.release_date` + precision, `album.total_tracks`, `album.album_type`, images. Those feed the era panels via `enrichTrackMetadata`.

**Playlists:** `/playlists/{id}/tracks` is deprecated in favour of `/items`, and the playlist object's `tracks` field is now `items` — `getPlaylists` normalises both back to `tracks` so the frontend contract is unchanged.

**Scopes:** every endpoint's scope must be in `SpotifyService.scope`, or Spotify answers 403 and the caller sees an empty list rather than an error. Changing that list forces every user to re-authorise, so batch such changes.

> The consequence: this app's own data is worth more than Spotify's. Play history, annotations, tags, lyrics and collections cannot be taken away by a changelog. Treat Spotify metadata as an enrichment layer that the UI must work without.

## LRCLib, translations, video search

- **LRCLib has one client:** [`src/lyrics-fetch/lrclib.util.ts`](src/lyrics-fetch/lrclib.util.ts) (`findOnLrclib`). Exact lookup with duration, then search ranked by `pickBest` (duration closeness, synced over plain, never instrumentals), then once more with the edition noise stripped from the title ("- Remastered 2011", "(feat. X)"). Null = not there; network/5xx throws so the queue retries. Every import stores what it took in `SongLyrics.lrclibMatch` — the frontend shows it, so keep it filled when adding an import path.
- **Player commands** (`SpotifyService.play/pause/skip/seek`) share `playerCommand`, which maps Spotify's refusals to errors with a `code` (`SPOTIFY_NO_ACTIVE_DEVICE` 409, `SPOTIFY_PREMIUM_REQUIRED` / `SPOTIFY_PLAYER_REFUSED` 403). Scope `user-modify-playback-state` was already granted.
- **Translations** ([`translation.service.ts`](src/song-lyrics/translation.service.ts)): one `LyricsTranslation` row per lyrics + language, made from a specific `SongLyrics.version` (`stale` once the text moved on). `lines[i]` belongs to `lineNumber i + 1`. DeepL with `DEEPL_API_KEY`, else the keyless MyMemory API (≈5k characters/day per server; quota errors carry `code: 'TRANSLATION_QUOTA'`).
- **Video suggestions** ([`video-search.service.ts`](src/songs/video-search.service.ts)): YouTube Data API, 100 quota units per search, cached in memory per song for a day. Without `YOUTUBE_API_KEY` it answers `configured: false` and the UI falls back to a search link.

## BullMQ queue pattern (optional Redis)
```typescript
// Inject with @Optional so service still works without Redis configured
@Optional() @InjectQueue(QUEUE_NAME) private queue: Queue | null
```
See [`src/lyrics-fetch/lyrics-fetch.module.ts`](src/lyrics-fetch/lyrics-fetch.module.ts) for reference.

## Spotify service key methods
File: [`src/spotify/spotify.service.ts`](src/spotify/spotify.service.ts)
- `getValidAccessToken(userId)` — handles token refresh automatically
- `getAudioFeatures(userId, spotifyId)` — checks `Song.audioFeatures` cache first, then Spotify API, caches result
- `getCurrentTrack(userId)` — returns `SpotifyCurrentlyPlayingResponse | null`
- **Route order**: `@Get('audio-features/:id')` must be before any `@Get(':id')` to avoid route conflicts

## Module → route map
| Module | Base route | Key responsibility |
|---|---|---|
| [`auth`](src/auth/) | `/auth` | Login, JWT, forced first-login password change |
| [`users`](src/users/) | `/admin/users` | Admin-only account provisioning + owner bootstrap |
| [`spotify`](src/spotify/) | `/spotify` | Currently playing, search, audio-features, seek, `player/{play,pause,next,previous}` |
| [`saved-lyrics`](src/saved-lyrics/) | `/saved-lyrics` | User's saved songs (CRUD, visibility, tags) |
| [`songs`](src/songs/) | `/songs` | Shared canonical Song entities, `:id/video/suggestions` (YouTube, needs `YOUTUBE_API_KEY`) |
| [`song-lyrics`](src/song-lyrics/) | `/songs/:id/lyrics` | Shared structured lyrics per Song, LRCLib preview/batch, `translation` |
| [`song-tags`](src/song-tags/) | `/song-tags` | CONTEXT/MOOD tags on shared Songs |
| [`song-notes`](src/song-notes/) | `/song-notes` | Per-user notes on shared Songs |
| [`lyrics`](src/lyrics/) | `/lyrics` | Legacy per-SavedLyric structured lyrics |
| [`line-annotations`](src/line-annotations/) | `/line-annotations` | Per-line user annotations |
| [`lyrics-fetch`](src/lyrics-fetch/) | *(queue worker)* | Fetch from LRCLib, update fetchStatus |
| [`search`](src/search/) | `/search` | Cross-entity full-text search |
| [`search-history`](src/search-history/) | `/search-history` | Spotify search history |
| [`library`](src/library/) | `/library` | Spotify library tracks + community insights |
| [`collections`](src/collections/) | `/collections` | Song collections (CRUD + items + reorder) |
| [`analytics`](src/analytics/) | `/analytics` | Words, emotions, artists, themes, timeline, language, artist-graph, era, social |
| [`digest`](src/digest/) | `/digest` | Weekly digest (cron Mon 08:00 + read endpoint) |
| [`feature-requests`](src/feature-requests/) | `/feature-requests` | Bugs + feature wishes (`kind` field) |
| [`lyrics-takes`](src/lyrics-takes/) | `/lyrics-takes` | Takes from vizzy for the inbox: list, one by id, per song, `:id/reviewed`, delete |
| [`tikky-sync`](src/tikky-sync/) | `/tikky/v1/lists` | Sync store for the Tikky Takka app ([plan](../TIKKY_SYNC_PLAN.md)): ciphertext records per list, `seq` handed out under a row lock. No `JwtAuthGuard` on purpose: owner routes use `ApiTokenGuard`, `:listId/sync` the list token (`TikkyListGuard`). The only throttled controller; CORS via `TIKKY_ORIGINS` |
| [`integrations`](src/integrations/) | `/api-tokens`, `/integrations/*` | Personal API tokens (`ApiTokenGuard`), vizzy endpoints (a take without `spotifyId` is matched to a song by title + artist in `TakeSongResolver`: known song → play history → library → Spotify search, else 422), `integrations/events` (sync log: every vizzy call lands in `IntegrationEvent` through `VizzyLogInterceptor`, newest 300 per user), `integrations/feedback` (export of bugs + wishes for `npm run feedback:pull`; status change admin-only) |

## Shared Song model (feat/saved-songs-rework)

The codebase is mid-migration from per-user lyrics to a shared canonical `Song` entity.

**Architecture goal:** `n users → n SavedLyric bookmarks → 1 Song → 1 SongLyrics`

**Rule for new code:** write to `Song`/`SongLyrics` — not to `SavedLyric.lyricsStructured` (legacy `Lyrics` model). Both models co-exist during migration; legacy data is still read where `Song`/`SongLyrics` hasn't been populated yet.

```
Song (1 per spotifyId, shared by all users)
  ├─ SongLyrics?        ← shared lyrics document (rawText + version + status)
  │    ├─ LyricsSection[]   ← label + startLine + position (verse/chorus/bridge)
  │    ├─ LyricsLine[]      ← shared; LineAnnotation[] is still per-user
  │    └─ LyricsVersion[]
  ├─ SongTag[]          ← shared community tags (addedBy: userId)
  └─ SongNote[]         ← per-user notes on the shared Song (replaces SavedLyric.note)

SavedLyric (user bookmark)
  ├─ songId → Song      ← NEW link (nullable during migration)
  ├─ note / isFavorite / visibility / listeningContext  ← stay per-user
  └─ lyricsStructured Lyrics?  ← LEGACY, do not write here in new code
```

See [REFACTORING_SHARED_LYRICS.md](../REFACTORING_SHARED_LYRICS.md) for full migration plan.

## Schema quick reference ([prisma/schema.prisma](prisma/schema.prisma))

### Enums
- `TagType`: `CONTEXT | MOOD`
- `Visibility`: `PRIVATE | FRIENDS | PUBLIC`
- `LyricsFetchStatus`: `IDLE | FETCHING | DONE | FAILED`
- `FeatureStatus`: `DRAFT | MUST_HAVE | WORKING_ON_IT | DONE | DECLINED`
- `LyricsStatus`: `DRAFT | WORK_IN_PROGRESS | FINISHED` (on `SongLyrics`)

### Models — shared Song layer (new)
| Model | Key fields | Notes |
|---|---|---|
| `Song` | `spotifyId` (unique), `title`, `artist`, `artists[]`, `fetchStatus`, `audioFeatures Json?` | One per Spotify track |
| `SongLyrics` | `songId` (unique), `rawText`, `version`, `lastEditedBy`, `status`, `lrclibSource` | One per Song |
| `LyricsSection` | `songLyricsId`, `label`, `startLine`, `position` | Verse/chorus/bridge markers |
| `SongTag` | `songId?`, `savedLyricId?`, `tag`, `type`, `addedBy?` | Either shared (songId) or legacy (savedLyricId) |
| `SongNote` | `songId`, `userId`, `text` — `@@unique([userId, songId])` | Per-user notes on shared Song |

### Models — per-user / legacy
| Model | Key fields | Notes |
|---|---|---|
| `SavedLyric` | `userId`, `songId?`, `spotifyId?` | Bookmark; `songId` link added in rework |
| `Lyrics` | `savedLyricId` | Legacy per-user structured lyrics — read-only in new code |
| `LyricsLine` | `lyricsId?`, `songLyricsId?`, `lineNumber`, `timestampMs?`, `singer?` | Works with both models |
| `LyricsVersion` | `lyricsId?`, `songLyricsId?` | Works with both models |
| `LineAnnotation` | `lineId`, `userId` — `@@unique([userId, lineId])` | Always per-user |
| `PlayHistory` | `userId`, `spotifyId`, `track`, `artist`, `artists[]`, `playedAt` | Index on `[userId, playedAt(sort: Desc)]` |
| `FeatureRequest` | `userId`, `kind` (`'feature'|'bug'`), `status FeatureStatus`, `page?` | Has `votes FeatureRequestVote[]` |
| `FeatureRequestVote` | `userId`, `requestId` — `@@unique([userId, requestId])` | Upvotes on feature requests |

### Artist fields pattern (SavedLyric, SearchHistory, LibraryTrack, Song, PlayHistory)
- `artist String` — primary/first artist (used for lyrics.ovh, analytics, sort)
- `artists String[]` — all artists stored separately
- Derive in service: `artist = artists[0] ?? ''`

