/** Limits of the Tikky sync endpoint; see TIKKY_SYNC_PLAN.md. */

/** Records a client may send in one sync call. */
export const MAX_PUSH_RECORDS = 500;
/** Characters of one record's (base64) ciphertext. */
export const MAX_BLOB_LENGTH = 8192;
/** Opaque record key, chosen by the client. */
export const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Records one list may hold. */
export const MAX_RECORDS_PER_LIST = 50_000;
/** Lists one account may own. */
export const MAX_LISTS_PER_USER = 50;
/** Records one sync call returns; the client asks again while `more` is set. */
export const PULL_PAGE_SIZE = 500;
/** A list nobody synced for this long is removed by the daily cleanup. */
export const STALE_AFTER_DAYS = 365;

/** 500 × 8 kB does not fit Express' default of 100 kB. */
export const SYNC_BODY_LIMIT = '5mb';
/** The one route that gets `SYNC_BODY_LIMIT` (see main.ts). */
export const SYNC_ROUTE_PATTERN = /^\/tikky\/v1\/lists\/[^/]+\/sync\/?$/;

/** Throttling, per IP. */
export const THROTTLE_TTL_MS = 60_000;
export const THROTTLE_SYNC_LIMIT = 60;
export const THROTTLE_CREATE_LIMIT = 10;

export const TOKEN_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
