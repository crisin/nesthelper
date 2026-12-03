#!/usr/bin/env node
// Bugs and feature wishes from the deployed app, as local files to work from.
//
//   npm run feedback:pull                       open entries → feedback/open.{json,md}
//   npm run feedback:pull -- --status=all       everything
//   npm run feedback:pull -- --kind=bug --since=2026-12-01
//   npm run feedback:status -- <id> DONE        set a status (admin token)
//
// Needs NH_API_URL and NH_API_TOKEN, from the environment or from
// .env.feedback.local in the repo root (see .env.feedback.example). The token
// is a personal API token ("nh_…") made in the app's settings.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = join(ROOT, '.env.feedback.local');
const OUT_DIR = join(ROOT, 'feedback');
const STATUSES = ['DRAFT', 'MUST_HAVE', 'WORKING_ON_IT', 'DONE', 'DECLINED'];
const STATUS_ORDER = ['WORKING_ON_IT', 'MUST_HAVE', 'DRAFT', 'DONE', 'DECLINED'];

function fail(message) {
  console.error(`feedback: ${message}`);
  process.exit(1);
}

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const API_URL = (process.env.NH_API_URL ?? '').replace(/\/+$/, '');
const TOKEN = process.env.NH_API_TOKEN ?? '';
if (!API_URL || !TOKEN) {
  fail(
    'NH_API_URL und NH_API_TOKEN fehlen — .env.feedback.example nach ' +
      '.env.feedback.local kopieren und ausfüllen.',
  );
}

async function call(path, init = {}) {
  let res;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    fail(`${API_URL} nicht erreichbar (${err.cause?.code ?? err.message})`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = text;
    try {
      const body = JSON.parse(text);
      detail = [body.message].flat().join('; ') || text;
    } catch {
      // not JSON — show the raw body
    }
    fail(`${res.status} ${res.statusText} — ${detail.slice(0, 300)}`);
  }
  return JSON.parse(text);
}

function flags(args) {
  const out = {};
  for (const arg of args) {
    const m = /^--([a-z]+)=(.*)$/.exec(arg);
    if (!m) fail(`unbekanntes Argument: ${arg}`);
    out[m[1]] = m[2];
  }
  return out;
}

function day(iso) {
  return iso.slice(0, 10);
}

function markdown(data, label) {
  const lines = [
    `# Feedback (${label})`,
    '',
    `Stand ${data.generatedAt} · ${data.count} Einträge · Quelle ${API_URL}`,
    '',
    'Status setzen: `npm run feedback:status -- <id> <STATUS>`',
    '',
  ];
  const groups = [
    ['Bugs', data.items.filter((i) => i.kind === 'bug')],
    ['Features & Ideen', data.items.filter((i) => i.kind !== 'bug')],
  ];
  for (const [heading, items] of groups) {
    if (items.length === 0) continue;
    lines.push(`## ${heading} (${items.length})`, '');
    // Status first, the server's order (votes, then newest) within a status.
    const sorted = [...items].sort(
      (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
    );
    for (const item of sorted) {
      const title = item.title?.trim() || item.content.split('\n')[0].slice(0, 80);
      const meta = [
        `id \`${item.id}\``,
        `${item.votes} Votes`,
        item.page ? `Seite \`${item.page}\`` : null,
        item.author ? `von ${item.author}` : null,
        `erstellt ${day(item.createdAt)}`,
        day(item.updatedAt) !== day(item.createdAt)
          ? `geändert ${day(item.updatedAt)}`
          : null,
      ].filter(Boolean);
      lines.push(
        `### [${item.status}] ${title}`,
        '',
        meta.join(' · '),
        '',
        ...item.content.trim().split('\n').map((l) => `> ${l}`),
        '',
      );
    }
  }
  return lines.join('\n');
}

async function pull(args) {
  const opts = flags(args);
  const query = new URLSearchParams();
  for (const key of ['status', 'kind', 'since']) {
    if (opts[key]) query.set(key, opts[key]);
  }
  const unknown = Object.keys(opts).filter(
    (k) => !['status', 'kind', 'since'].includes(k),
  );
  if (unknown.length) fail(`unbekannte Option: --${unknown[0]}`);

  const qs = query.toString();
  const data = await call(`/integrations/feedback${qs ? `?${qs}` : ''}`);

  // "open" is the default view; any other filter gets its own file name so
  // it does not pass for the open list.
  const filtered = Boolean(opts.kind || opts.since) || (opts.status ?? 'open') !== 'open';
  const name = filtered ? 'filtered' : 'open';
  const label = filtered ? qs.replaceAll('&', ', ') : 'offen';

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(join(OUT_DIR, `${name}.json`), JSON.stringify(data, null, 2) + '\n');
  writeFileSync(join(OUT_DIR, `${name}.md`), markdown(data, label) + '\n');

  const bugs = data.items.filter((i) => i.kind === 'bug').length;
  console.log(
    `${data.count} Einträge (${bugs} Bugs, ${data.count - bugs} Features) → ` +
      `feedback/${name}.md, feedback/${name}.json`,
  );
}

async function setStatus(args) {
  const [id, raw] = args;
  const status = (raw ?? '').toUpperCase();
  if (!id || !STATUSES.includes(status)) {
    fail(`Aufruf: feedback:status -- <id> <${STATUSES.join('|')}>`);
  }
  const item = await call(
    `/integrations/feedback/${encodeURIComponent(id)}/status`,
    { method: 'PATCH', body: JSON.stringify({ status }) },
  );
  console.log(`${item.id} → ${item.status} (${item.title ?? item.content.slice(0, 60)})`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'pull') await pull(rest);
else if (command === 'status') await setStatus(rest);
else fail('Aufruf: feedback.mjs pull [--status= --kind= --since=] | status <id> <STATUS>');
