# Tikky Sync — Abgleich-Endpunkt für Tikky Takka

## Überblick

Tikky Takka (Flutter-App, eigenes Repo `tikky_takka`) speichert alles lokal.
Neu sollen mehrere Geräte ein Set gemeinsam führen können. Dieses Backend
bekommt dafür ein kleines, eigenständiges Modul: einen **dummen Ablageort für
verschlüsselte Sätze**, je Liste. Zusammengeführt wird auf den Geräten, nicht
hier. Das Konzept der App steht in `tikky_takka/docs/design/SYNC.md`.

**Status:** Arbeitsauftrag, nichts gebaut. Das Modul berührt keine
bestehenden Tabellen, Routen oder das Frontend.

## Was der Server tut und was nicht

- Er hält je Liste den **neuesten Stand je Satz** (`key` → `rev`, `blob`).
- Er vergibt je Liste eine laufende Nummer (`seq`), damit ein Gerät „alles
  seit Nummer X“ holen kann.
- Er liest keinen Inhalt. `blob` ist auf dem Gerät verschlüsselt, `key` ist
  eine undurchsichtige Zeichenkette.
- Er kennt keine Personen, Einträge oder Sets und führt nichts zusammen. Die
  einzige Regel: Ein Satz ersetzt den gespeicherten nur, wenn er neuer ist.

## Zugang

Zwei Arten, beide ohne `JwtAuthGuard`. Das ist eine bewusste Ausnahme von der
Regel in `CLAUDE.md` und steht als Kommentar am Controller.

| Wer | Womit | Darf |
|---|---|---|
| Besitzer (hat ein Konto hier) | persönliches API-Token, `ApiTokenGuard` | Liste anlegen, eigene Listen sehen, Liste löschen |
| Mitglied (kein Konto) | Listen-Token: `Authorization: Bearer <token>` | Sätze dieser einen Liste senden und holen |

Das Listen-Token leitet die App aus dem Geheimnis der Einladung ab. Der
Server speichert nur `sha256(token)` als Hex (`tokenHash`) und vergleicht mit
`timingSafeEqual`. Der Besitzer schickt beim Anlegen den Hash, nie das Token.

`ApiTokenGuard` und `ApiTokensService` liegen in `IntegrationsModule` und
werden dort bisher nicht exportiert: `exports: [ApiTokenGuard,
ApiTokensService]` ergänzen und `IntegrationsModule` im neuen Modul
importieren.

## Datenmodell (`backend/prisma/schema.prisma`)

```prisma
// ─── Tikky sync: encrypted records of shared lists ──────────────────────────
// The server stores ciphertext only and never merges; see TIKKY_SYNC_PLAN.md.

model TikkyList {
  /** client-made UUID (the id of the shared set in the app) */
  id         String   @id
  ownerId    String
  /** sha256 (hex) of the list token derived from the invite secret */
  tokenHash  String
  /** last seq handed out; every accepted record gets head + 1 */
  head       Int      @default(0)
  createdAt  DateTime @default(now())
  lastSyncAt DateTime @default(now())

  owner   User          @relation(fields: [ownerId], references: [id], onDelete: Cascade)
  records TikkyRecord[]

  @@index([ownerId])
  @@index([lastSyncAt])
}

model TikkyRecord {
  listId String
  /** opaque, chosen by the client, 1–64 chars [A-Za-z0-9_-] */
  key    String
  /** client clock, UTC milliseconds; higher wins */
  rev    BigInt
  /** position in the list's change order */
  seq    Int
  /** base64 ciphertext */
  blob   String

  list TikkyList @relation(fields: [listId], references: [id], onDelete: Cascade)

  @@id([listId, key])
  @@index([listId, seq])
}
```

`User` bekommt `tikkyLists TikkyList[]`. Migration:
`npx prisma migrate dev --name add_tikky_sync`, danach `npx prisma generate`.

`rev` ist `BigInt` (Millisekunden passen nicht in `Int`). In den Antworten
als Zahl ausgeben (`Number(rev)`), sonst scheitert `JSON.stringify`.

## Endpunkte (Präfix `/tikky/v1`)

### `PUT /tikky/v1/lists/:listId` — `ApiTokenGuard`

Body `{ "tokenHash": "<64 hex>" }`. Legt die Liste an.

- `listId` muss eine UUID sein.
- Gibt es sie schon mit demselben Besitzer und demselben `tokenHash`: 200,
  nichts ändert sich (die App darf den Aufruf wiederholen).
- Gibt es sie schon mit anderem Besitzer oder anderem Hash: 409.
- Mehr als `MAX_LISTS_PER_USER` (50) Listen: 409 mit `code:
  'TIKKY_LIST_LIMIT'`.
- Antwort: `{ "id", "head", "createdAt" }`.

### `GET /tikky/v1/lists` — `ApiTokenGuard`

Die eigenen Listen: `[{ "id", "head", "records": <anzahl>, "createdAt",
"lastSyncAt" }]`. Zum Aufräumen.

### `DELETE /tikky/v1/lists/:listId` — `ApiTokenGuard`

Löscht die Liste mit allen Sätzen. Fremde Liste oder unbekannt: 404. Antwort
204.

### `POST /tikky/v1/lists/:listId/sync` — Listen-Token

Senden und Holen in einem Aufruf.

Anfrage:

```json
{ "since": 41,
  "push": [ { "key": "…", "rev": 1764790000000, "blob": "…" } ] }
```

Antwort:

```json
{ "head": 57,
  "records": [ { "key": "…", "rev": 1764790000000, "seq": 42, "blob": "…" } ],
  "more": false }
```

Ablauf, **in einer Transaktion**:

1. Liste sperren: `SELECT … FROM "TikkyList" WHERE id = $1 FOR UPDATE`
   (`$queryRaw`). Das reiht alle Schreiber einer Liste ein. Ohne die Sperre
   kann ein Leser eine höhere `seq` sehen, bevor eine niedrigere geschrieben
   ist, und überspringt sie für immer.
2. Je Satz in `push`, in der gesendeten Reihenfolge:
   - unbekannter `key` → anlegen;
   - bekannt und `rev` größer → ersetzen;
   - bekannt, `rev` gleich und `blob` größer (einfacher Zeichenvergleich) →
     ersetzen. So kommen alle zum selben Stand, wenn zwei Geräte denselben
     Zeitstempel treffen;
   - sonst → verwerfen, ohne Fehler.
   Jeder angenommene Satz bekommt `seq = ++head`.
3. `head` und `lastSyncAt` der Liste schreiben.
4. Holen: `WHERE listId = … AND seq > since ORDER BY seq LIMIT 500`.
   `more: true`, wenn es mehr gibt; die App ruft dann mit dem höchsten
   erhaltenen `seq` als `since` erneut auf.

Die Antwort darf die eben gesendeten Sätze wieder enthalten; die App erkennt
sie am gleichen Stand.

Fehler: Unbekannte Liste und falsches Token geben beide 401, damit sich
Listen-ids nicht abfragen lassen. Überschrittene Grenzen wie unten.

## Grenzen (Konstanten in `tikky-sync.constants.ts`)

| Grenze | Wert | Antwort |
|---|---|---|
| Sätze je `push` | 500 | 400 |
| `blob` je Satz | 8 192 Zeichen | 400 |
| `key` | 1–64 Zeichen, `[A-Za-z0-9_-]` | 400 |
| Sätze je Liste | 50 000 | 409, `code: 'TIKKY_LIST_FULL'` |
| Listen je Besitzer | 50 | 409, `code: 'TIKKY_LIST_LIMIT'` |
| Body | Express-Standard 100 kB reicht nicht für 500 × 8 kB: für diese eine Route `json({ limit: '5mb' })` | 413 |

DTOs mit `class-validator` (`ValidationPipe` läuft global mit `whitelist` und
`forbidNonWhitelisted`), `push` mit `@ValidateNested({ each: true })` und
`@ArrayMaxSize`.

**Drosselung:** Im Backend gibt es bisher keine. `@nestjs/throttler` nur für
diesen Controller: 60 Aufrufe je Minute und IP auf `sync`, 10 je Minute auf
`PUT`. Hinter Railway steht ein Proxy, also `app.set('trust proxy', 1)`
prüfen, sonst zählt alles auf eine IP.

## Aufräumen

`@Cron` einmal täglich: Listen mit `lastSyncAt` älter als 365 Tage löschen.
Die Geräte behalten ihre Daten; die App meldet dann „Liste auf dem Server
abgelaufen“ und der Besitzer kann sie neu anlegen.

## CORS (`backend/src/main.ts`)

Die Web-Fassung von Tikky Takka läuft auf GitHub Pages, also einer anderen
Herkunft als `FRONTEND_URL`.

- Neue Variable `TIKKY_ORIGINS` (durch Komma getrennt, z. B.
  `https://crisin.github.io`). In Produktion ist `origin` dann das Array aus
  `FRONTEND_URL` und diesen Werten.
- Weiter ein **Array, kein Callback** (siehe Kommentar in `main.ts`).
- Lokal `http://localhost:5180` in `devOrigins` aufnehmen (dort liefert
  `tools/serve_web.py` den Web-Build aus).
- `backend/.env.example` und `docker-compose.yml` ergänzen; auf Railway die
  Variable setzen.

Die nativen Apps (iOS, Android, Windows) brauchen kein CORS.

## Dateien

```
backend/src/tikky-sync/
├── tikky-sync.module.ts        # imports PrismaModule, IntegrationsModule
├── tikky-sync.controller.ts    # die vier Routen
├── tikky-sync.service.ts       # createList, listLists, deleteList, sync, purgeStale
├── tikky-list.guard.ts         # Listen-Token → req.tikkyListId
├── tikky-sync.constants.ts
├── tikky-sync.spec.ts
└── dto/
    ├── create-list.dto.ts
    └── sync.dto.ts
```

Dazu: `app.module.ts` (Modul eintragen), `integrations.module.ts` (exports),
`schema.prisma` + Migration, `main.ts` (CORS, Body-Grenze), `.env.example`,
`docker-compose.yml`, Zeile in `CLAUDE.md` unter „Project structure“.

## Tests (`tikky-sync.spec.ts`, Muster wie `integrations.spec.ts`)

- Anlegen: neu, wiederholt (gleich), fremd (409), Grenze (409).
- Guard: richtiges Token, falsches Token, unbekannte Liste → beide 401.
- `sync`: neuer Satz bekommt `seq`; älterer `rev` wird verworfen; gleicher
  `rev` entscheidet über `blob`; `since` filtert; `more` bei mehr als 500;
  volle Liste gibt 409 und schreibt nichts.
- Zwei gleichzeitige `sync` auf dieselbe Liste vergeben keine `seq` doppelt
  (gegen eine echte Datenbank, falls die Tests eine haben; sonst von Hand
  prüfen und im PR vermerken).
- DTO: zu langer `blob`, ungültiger `key`, zu viele Sätze.
- Löschen: eigene Liste 204 und Sätze weg, fremde 404.
- Aufräumen: nur Listen über 365 Tage.

## Fertig, wenn

1. `npm run lint`, `npm test` und `npm run build` im Backend sauber sind.
2. Mit `curl` gegen das lokale Backend: Liste anlegen, von zwei „Geräten“
   abwechselnd senden und holen, beide sehen am Ende dieselben Sätze.
3. Ein Aufruf von `http://localhost:5180` kommt durch CORS.
4. Nach dem Deploy: `TIKKY_ORIGINS` auf Railway gesetzt, `GET /health` grün,
   derselbe `curl`-Lauf gegen die Produktions-Adresse.

## Nicht Teil dieses Auftrags

- Live-Verbindung (WebSocket, SSE). Die App fragt alle zehn Sekunden.
- Oberfläche im Lyrics-Helper-Frontend. Später denkbar: die eigenen Listen
  unter Einstellungen neben den API-Tokens.
- Mitglieder einzeln ausladen. Alle Mitglieder teilen ein Token; ausladen
  heißt Liste löschen und neu anlegen.
