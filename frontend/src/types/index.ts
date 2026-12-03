export type Role = 'USER' | 'ADMIN'

export interface User {
  id: string
  email: string
  name?: string
  role: Role
  isActive: boolean
  /** The ADMIN_EMAIL owner account — cannot be demoted, deactivated or deleted. */
  isProtected: boolean
  mustChangePassword: boolean
  lastLoginAt?: string | null
  createdAt: string
}

/** A row in the admin user list. */
export interface AdminUser extends User {
  savedSongs: number
}

/** Response of create/reset — `tempPassword` is shown exactly once. */
export interface ProvisionedUser {
  user: User
  tempPassword: string
}

export interface SpotifyCurrentlyPlayingResponse {
  item: {
    id: string
    name: string
    artists: { name: string }[]
    album: { images: { url: string }[] }
    duration_ms: number
  } | null
  progress_ms: number | null
  is_playing: boolean
}

export interface AuthResponse {
  access_token: string
  user: User
}

export interface SearchHistoryItem {
  id: string
  spotifyId: string
  track: string
  artist: string
  artists: string[]
  url: string
  imgUrl?: string
  createdAt: string
}

// ─── Shared song entity ────────────────────────────────────────────────────────

export interface SongTag {
  id: string
  songId: string | null
  tag: string
  type: 'CONTEXT' | 'MOOD'
  addedBy: string | null
  createdAt: string
}

export interface LyricsLine {
  id: string
  lineNumber: number
  text: string
  timestampMs?: number | null
  singer?: string | null
  annotations?: LineAnnotation[]
}

export interface LyricsSection {
  id: string
  label: string
  startLine: number
  position: number
}

export type LyricsStatus = 'DRAFT' | 'WORK_IN_PROGRESS' | 'FINISHED'

/** The snapshot's text is not sent along — restoring goes by version number. */
export interface LyricsVersion {
  id: string
  version: number
  createdAt: string
}

export interface SongLyrics {
  id: string
  songId: string
  rawText: string
  version: number
  lastEditedBy: string | null
  lrclibSource: boolean
  /** The LRCLib entry the text came from; null for typed, pasted or older imports. */
  lrclibMatch?: LrclibMatch | null
  status: LyricsStatus
  createdAt: string
  updatedAt: string
  lines: LyricsLine[]
  versions: LyricsVersion[]
  sections: LyricsSection[]
}

export interface LrclibStats {
  total: number
  lrclibCount: number
}

export type LyricsFetchStatus = 'IDLE' | 'FETCHING' | 'DONE' | 'FAILED'

export interface Song {
  id: string
  spotifyId: string
  title: string
  artist: string
  artists: string[]
  imgUrl?: string | null
  spotifyUrl?: string | null
  videoUrl?: string | null
  fetchStatus: LyricsFetchStatus
  firstSeenAt: string
  updatedAt: string
  lyrics?: SongLyrics | null
  tags?: SongTag[]
  hasLyrics?: boolean
  saveCount?: number
}



// ─── Personal bookmark ────────────────────────────────────────────────────────

export interface SavedLyric {
  id: string
  userId: string
  songId: string | null
  note?: string | null
  isFavorite?: boolean
  artistColors?: Record<string, string> | null
  createdAt: string
  song?: Song | null
}

// ─── Line annotations ──────────────────────────────────────────────────────────

export interface LineAnnotation {
  id: string
  lineId: string
  userId: string
  user: { id: string; name: string | null }
  text: string
  emoji?: string | null
  createdAt: string
  updatedAt: string
}

export interface SongNote {
  id: string
  songId: string
  userId: string
  user: { id: string; name: string | null }
  text: string
  createdAt: string
  updatedAt: string
}

// ─── Phase 2: Collections ─────────────────────────────────────────────────────

export interface CollectionItem {
  id: string
  collectionId: string
  savedLyricId?: string | null
  lineId?: string | null
  position: number
  addedAt: string
  savedLyric?: (SavedLyric & { song?: Song | null }) | null
  line?: (LyricsLine & {
    songLyrics?: { song: Pick<Song, 'id' | 'title' | 'artist' | 'artists'> } | null
  }) | null
}

export interface Collection {
  id: string
  userId: string
  name: string
  description?: string | null
  isPublic: boolean
  createdAt: string
  updatedAt: string
  _count?: { items: number }
  items?: CollectionItem[]
  user?: { name: string | null }
}

// ─── Song insights ─────────────────────────────────────────────────────────────

export interface TrackInsights {
  saveCount: number
  tagDistribution: { tag: string; count: number }[]
  mostAnnotatedLines: { text: string; lineNumber: number; count: number }[]
}

// ─── Phase 4: Analytics ───────────────────────────────────────────────────────

export interface WordFrequency { word: string; count: number }
export interface TagCount { tag: string; count: number }
export interface ArtistCount { artist: string; count: number }
export interface WeekCount { week: string; count: number }

// ─── Phase 4: Memory Timeline ─────────────────────────────────────────────────

export interface TimelineSong {
  id: string
  track: string
  artist: string
  artists: string[]
  lyrics?: string | null
  createdAt: string
  tags: { tag: string }[]
  searchHistory?: { imgUrl?: string | null; spotifyId?: string } | null
}

export interface TimelineMonth {
  month: string
  year: number
  dominantMood: string | null
  songs: TimelineSong[]
}

// ─── Phase 4: Weekly Digest ───────────────────────────────────────────────────

export interface DigestContent {
  savedCount: number
  topWord: string | null
  topArtist: string | null
  communityInsight: string | null
}

export interface Digest {
  id: string
  userId: string
  weekStart: string
  content: DigestContent
  read: boolean
  createdAt: string
}

// ─── LRCLib preview ───────────────────────────────────────────────────────────

export interface LrclibPreviewLine {
  text: string
  timestampMs?: number
}

/** What LRCLib matched, kept with the lyrics so an import can be checked. */
export interface LrclibMatch {
  trackName: string
  artistName: string
  albumName: string
  /** Seconds. */
  duration: number
  synced: boolean
  lineCount: number
  /** Seconds between the LRCLib entry and the Spotify track, when known. */
  durationDiff: number | null
  /** The title it was found under, when that is not the Spotify title. */
  searchedAs: string | null
  fetchedAt: string
}

export interface LrclibPreview {
  trackName: string
  artistName: string
  albumName: string
  isSynced: boolean
  lines: LrclibPreviewLine[]
  match: LrclibMatch
}

// ─── Translation ──────────────────────────────────────────────────────────────

export interface LyricsTranslation {
  lang: string
  sourceLang: string | null
  provider: string
  version: number
  /** The lyrics changed since it was made. */
  stale: boolean
  /** Index i belongs to lineNumber i + 1; '' = nothing to show. */
  lines: string[]
  createdAt: string
}

export interface LyricsTranslationResponse {
  provider: 'deepl' | 'mymemory'
  translation: LyricsTranslation | null
}

// ─── Music video suggestions ──────────────────────────────────────────────────

export interface VideoSuggestion {
  videoId: string
  title: string
  channel: string
  thumbnail: string
}

export interface VideoSuggestions {
  /** False when the server has no YouTube API key. */
  configured: boolean
  query: string
  results: VideoSuggestion[]
  error?: string
}

// ─── Takes from vizzy ────────────────────────────────────────────────────────

/** One line vizzy heard, with its place in the song. */
export interface LyricsTakeLine {
  text: string
  startMs: number
  endMs: number
  repeat: boolean
}

/** What vizzy heard while a song played — rough lyrics with song times. */
export interface LyricsTake {
  id: string
  source: string
  recordedAt: string
  /** 'media': timed by the playback position; 'songchange': only roughly */
  clock: string
  durationMs: number | null
  heardMs: number
  fromMs: number
  toMs: number
  /** what vizzy said about its transcription: model, language, preset … */
  engine: Record<string, unknown> | null
  /** set once the take was gone through in the inbox */
  reviewedAt: string | null
  createdAt: string
  lines: LyricsTakeLine[]
}

interface LyricsTakeSong {
  song: { spotifyId: string; title: string; artist: string; imgUrl: string | null }
  /** what the song already has */
  songLyrics: 'none' | 'text' | 'synced'
}

export interface LyricsTakeListItem extends Omit<LyricsTake, 'lines'>, LyricsTakeSong {
  lineCount: number
}

/** One take as the inbox shows it: lines plus its song. */
export interface LyricsTakeDetail extends LyricsTake, LyricsTakeSong {}

/** One call vizzy made with an API token — a row of the sync log. */
export interface IntegrationEvent {
  id: string
  source: string
  kind: 'ping' | 'song' | 'take'
  /** HTTP status vizzy got */
  status: number
  ms: number
  createdAt: string
  detail: {
    spotifyId?: string | null
    title?: string | null
    artist?: string | null
    /** song lookup: vizzy asked with a Spotify id (missing on older entries) */
    byId?: boolean
    found?: boolean
    lines?: number
    timedLines?: number
    tags?: number
    created?: boolean
    takeId?: string
    /** take: "id", or how a take sent without one found its song */
    matchedBy?: string
    clock?: string
    heardMs?: number
    durationMs?: number | null
    error?: string
  }
}

// ─── Spotify Library (F15) ───────────────────────────────────────────────────

export interface SpotifyLibraryTrack {
  id: string
  name: string
  artists: { name: string }[]
  album: { name: string; images: { url: string }[] }
  duration_ms: number
  external_urls: { spotify: string }
}

export interface SpotifyLibraryPage<T> {
  items: T[]
  total: number
  limit: number
  offset: number
  next: string | null
}

export interface SpotifyPlaylist {
  id: string
  name: string
  description: string | null
  images: { url: string }[]
  tracks: { total: number }
  owner: { display_name: string }
  external_urls: { spotify: string }
}

export interface SpotifyPlaylistTrackItem {
  track: SpotifyLibraryTrack | null
  added_at: string
}

export interface SpotifySavedTrackItem {
  track: SpotifyLibraryTrack
  added_at: string
}

// ─── Play History ────────────────────────────────────────────────────────────

export interface PlayHistoryEntry {
  id: string
  spotifyId: string
  track: string
  artist: string
  artists: string[]
  imgUrl: string | null
  playedAt: string
}

// ─── Feature Requests ────────────────────────────────────────────────────────

export type FeatureStatus = 'DRAFT' | 'MUST_HAVE' | 'WORKING_ON_IT' | 'DONE' | 'DECLINED'

export interface FeatureRequest {
  id: string
  userId: string
  kind: string
  title: string | null
  content: string
  page: string | null
  status: FeatureStatus
  createdAt: string
  updatedAt: string
  user: { id: string; name: string | null }
  votes: { userId: string }[]
}

// ─── Analytics: Sprachprofil ─────────────────────────────────────────────────

export interface LanguageShare {
  language: 'de' | 'en' | 'unknown'
  songs: number
}

export interface SignatureWord {
  word: string
  count: number
  score: number
}

export interface ArtistSignature {
  artist: string
  songs: number
  words: SignatureWord[]
}

export interface LanguageProfile {
  songsWithLyrics: number
  languages: LanguageShare[]
  signatures: ArtistSignature[]
}

// ─── Analytics: Künstler-Netz ────────────────────────────────────────────────

export type EdgeKind = 'feature' | 'session' | 'tag' | 'collection'

export interface GraphNode {
  id: string
  name: string
  songCount: number
  imgUrl: string | null
  degree: number
  betweenness: number
  community: number
  x: number
  y: number
}

export interface GraphEdge {
  a: string
  b: string
  weight: number
  by: Record<EdgeKind, number>
  sampleTitles: string[]
}

export interface ArtistGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  clusters: { id: number; label: string | null; size: number; members: string[] }[]
  bridges: { id: string; name: string; betweenness: number; connects: string[] }[]
  stats: {
    artists: number
    soloArtists: number
    components: number
    largestComponent: number
    edgesDropped: number
  }
}

// ─── Analytics: Was uns verbindet ────────────────────────────────────────────

export interface TogetherData {
  users: { id: string; name: string | null; savedCount: number }[]
  rows: { artist: string; userIds: string[]; songCount: number }[]
  me: {
    total: number
    onlyMine: number
    sharedWithSome: number
    sharedWithAll: number
    exclusivityPct: number
    overlaps: { userId: string; name: string | null; sharedSongs: number; jaccard: number }[]
  }
  discovery: { userId: string; name: string | null; firstCount: number }[]
  gates: { activeUsers: number; rowsAfterFilter: number }
}

// ─── Analytics: Jahrgänge und Textdichte ─────────────────────────────────────

export interface EraProfile {
  coverage: { total: number; enriched: number }
  years: { year: number; count: number }[]
  density: {
    spotifyId: string
    title: string
    artist: string
    durationMs: number
    words: number
    wordsPerMinute: number
  }[]
  explicit: { count: number; of: number }
  albumTypes: { type: string; count: number }[]
}

export interface EnrichmentStatus {
  total: number
  enriched: number
  remaining: number
}

// ─── LRCLib-Stapelsuche ──────────────────────────────────────────────────────

export interface LrclibBatchStatus {
  total: number
  withLyrics: number
  missing: number
}

export interface LrclibBatchResult {
  checked: number
  saved: number
  remaining: number
  results: { title: string; artist: string; found: boolean; synced: boolean }[]
}

// ─── Persönliche API-Tokens (Verbundene Apps) ────────────────────────────────

export interface ApiTokenInfo {
  id: string
  name: string
  /** erste Zeichen des Tokens, zum Auseinanderhalten */
  prefix: string
  createdAt: string
  lastUsedAt: string | null
}

export interface CreatedApiToken {
  /** nur in dieser Antwort sichtbar */
  token: string
  info: ApiTokenInfo
}
