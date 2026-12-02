import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

/** Target languages the UI offers. */
export const TRANSLATION_LANGS = ['de', 'en'] as const;
export type TranslationLang = (typeof TRANSLATION_LANGS)[number];

/** Guards against translating a pasted novel on somebody's free quota. */
const MAX_LINES = 600;
const MAX_CHARS = 20_000;

export interface TranslationView {
  lang: string;
  sourceLang: string | null;
  provider: string;
  /** Lyrics version it was made from. */
  version: number;
  /** True when the lyrics changed since — lines may no longer line up. */
  stale: boolean;
  /** Index i belongs to lineNumber i + 1. '' = nothing to show for that line. */
  lines: string[];
  createdAt: Date;
}

interface ProviderResult {
  /** Same order and length as the input. */
  texts: string[];
  /** Set to the target language when the text already is in it. */
  sourceLang: string | null;
}

/**
 * Line-by-line machine translation of a song's lyrics, cached per song and
 * language so each text is translated once for everybody.
 *
 * Provider: DeepL when `DEEPL_API_KEY` is set (free tier: 500k characters a
 * month), otherwise MyMemory's keyless public API, which is rougher and capped
 * at about 5k characters a day per server.
 */
@Injectable()
export class TranslationService {
  private readonly logger = new Logger(TranslationService.name);
  private readonly deeplKey: string | undefined;
  private readonly myMemoryEmail: string | undefined;
  /** One run per song+language at a time; a double click shares the result. */
  private readonly inFlight = new Map<string, Promise<TranslationView>>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.deeplKey = config.get<string>('DEEPL_API_KEY')?.trim() || undefined;
    this.myMemoryEmail =
      config.get<string>('MYMEMORY_EMAIL')?.trim() || undefined;
  }

  get provider(): 'deepl' | 'mymemory' {
    return this.deeplKey ? 'deepl' : 'mymemory';
  }

  async get(spotifyId: string, lang: string): Promise<TranslationView | null> {
    const lyrics = await this.findLyrics(spotifyId);
    if (!lyrics) return null;
    const row = await this.prisma.lyricsTranslation.findUnique({
      where: { songLyricsId_lang: { songLyricsId: lyrics.id, lang } },
    });
    return row ? toView(row, lyrics.version) : null;
  }

  async create(
    spotifyId: string,
    lang: string,
    force = false,
  ): Promise<TranslationView> {
    if (!TRANSLATION_LANGS.includes(lang as TranslationLang)) {
      throw new BadRequestException(
        `Unsupported language "${lang}" (supported: ${TRANSLATION_LANGS.join(', ')})`,
      );
    }
    const key = `${spotifyId}:${lang}`;
    const running = this.inFlight.get(key);
    if (running) return running;

    const run = this.translate(spotifyId, lang, force).finally(() =>
      this.inFlight.delete(key),
    );
    this.inFlight.set(key, run);
    return run;
  }

  private async translate(
    spotifyId: string,
    lang: string,
    force: boolean,
  ): Promise<TranslationView> {
    const lyrics = await this.findLyrics(spotifyId);
    if (!lyrics) throw new NotFoundException('No lyrics to translate');

    if (!force) {
      const cached = await this.prisma.lyricsTranslation.findUnique({
        where: { songLyricsId_lang: { songLyricsId: lyrics.id, lang } },
      });
      if (cached && cached.version === lyrics.version) {
        return toView(cached, lyrics.version);
      }
    }

    const lines = await this.prisma.lyricsLine.findMany({
      where: { songLyricsId: lyrics.id },
      orderBy: { lineNumber: 'asc' },
      select: { lineNumber: true, text: true },
    });
    const total = lines.reduce((n, l) => n + l.text.length, 0);
    if (lines.length > MAX_LINES || total > MAX_CHARS) {
      throw new BadRequestException(
        `Lyrics too long to translate (${lines.length} lines, ${total} characters; max ${MAX_LINES} / ${MAX_CHARS})`,
      );
    }

    // A chorus sung four times is translated once.
    const unique = Array.from(
      new Set(lines.map((l) => l.text.trim()).filter(Boolean)),
    );
    if (unique.length === 0) {
      throw new NotFoundException('No lyrics to translate');
    }

    const result =
      this.provider === 'deepl'
        ? await this.viaDeepl(unique, lang)
        : await this.viaMyMemory(unique, lang);

    const sameLanguage = result.sourceLang === lang;
    const byText = new Map(unique.map((text, i) => [text, result.texts[i]]));
    const lastLine = lines.at(-1)?.lineNumber ?? 0;
    const out: string[] = Array.from({ length: lastLine }, () => '');
    if (!sameLanguage) {
      for (const line of lines) {
        const original = line.text.trim();
        const translated = (byText.get(original) ?? '').trim();
        // A line that comes back unchanged ("Oh-oh-oh") adds nothing.
        out[line.lineNumber - 1] =
          translated.toLowerCase() === original.toLowerCase() ? '' : translated;
      }
    }

    const data = {
      sourceLang: result.sourceLang,
      version: lyrics.version,
      provider: this.provider,
      lines: out,
    };
    const row = await this.prisma.lyricsTranslation.upsert({
      where: { songLyricsId_lang: { songLyricsId: lyrics.id, lang } },
      create: { songLyricsId: lyrics.id, lang, ...data },
      update: data,
    });
    this.logger.log(
      `Translated ${spotifyId} to ${lang} via ${this.provider} (${unique.length} unique lines, source=${result.sourceLang ?? '?'})`,
    );
    return toView(row, lyrics.version);
  }

  private async findLyrics(spotifyId: string) {
    return this.prisma.songLyrics.findFirst({
      where: { song: { spotifyId } },
      select: { id: true, version: true },
    });
  }

  // ── DeepL ───────────────────────────────────────────────────────────────────

  private async viaDeepl(
    texts: string[],
    lang: string,
  ): Promise<ProviderResult> {
    const key = this.deeplKey!;
    // Free-plan keys end in ":fx" and live on their own host.
    const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com';
    const out: string[] = [];
    const detected = new Map<string, number>();

    for (let i = 0; i < texts.length; i += 50) {
      const res = await fetch(`https://${host}/v2/translate`, {
        method: 'POST',
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `DeepL-Auth-Key ${key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: texts.slice(i, i + 50),
          target_lang: lang === 'en' ? 'EN-US' : lang.toUpperCase(),
          // One lyric line is one unit — never merge or split them.
          split_sentences: '0',
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const quota = res.status === 456 || res.status === 429;
        throw new ServiceUnavailableException({
          message: `DeepL answered ${res.status}${res.status === 456 ? ' (monthly quota used up)' : ''} ${body.slice(0, 200)}`,
          code: quota ? 'TRANSLATION_QUOTA' : 'TRANSLATION_FAILED',
        });
      }
      const data = (await res.json()) as {
        translations: { detected_source_language: string; text: string }[];
      };
      for (const t of data.translations) {
        out.push(t.text);
        const src = t.detected_source_language.toLowerCase();
        detected.set(src, (detected.get(src) ?? 0) + 1);
      }
    }
    return { texts: out, sourceLang: dominantLanguage(detected, texts.length) };
  }

  // ── MyMemory (keyless fallback) ─────────────────────────────────────────────

  private async viaMyMemory(
    texts: string[],
    lang: string,
  ): Promise<ProviderResult> {
    const out = new Array<string>(texts.length).fill('');
    const detected = new Map<string, number>();
    let failed = 0;
    let next = 0;

    const worker = async () => {
      while (next < texts.length) {
        const i = next++;
        try {
          const one = await this.myMemoryLine(texts[i], lang);
          out[i] = one.text;
          if (one.sourceLang) {
            detected.set(
              one.sourceLang,
              (detected.get(one.sourceLang) ?? 0) + 1,
            );
          }
        } catch (err) {
          if (err instanceof ServiceUnavailableException) throw err;
          failed++;
        }
      }
    };
    // Three at a time: gentle on a free service.
    await Promise.all([worker(), worker(), worker()]);

    if (failed > texts.length / 2) {
      throw new ServiceUnavailableException({
        message: `MyMemory failed for ${failed} of ${texts.length} lines`,
        code: 'TRANSLATION_FAILED',
      });
    }
    return { texts: out, sourceLang: dominantLanguage(detected, texts.length) };
  }

  private async myMemoryLine(
    text: string,
    lang: string,
  ): Promise<{ text: string; sourceLang: string | null }> {
    const params = new URLSearchParams({
      // The API takes at most 500 bytes per request.
      q: text.slice(0, 450),
      langpair: `autodetect|${lang}`,
    });
    if (this.myMemoryEmail) params.set('de', this.myMemoryEmail);
    const res = await fetch(
      `https://api.mymemory.translated.net/get?${params}`,
      { signal: AbortSignal.timeout(15_000) },
    );
    const data = (await res.json().catch(() => null)) as {
      responseData?: { translatedText?: string; detectedLanguage?: string };
      responseStatus?: number | string;
      quotaFinished?: boolean;
    } | null;
    const translated = data?.responseData?.translatedText ?? '';

    if (
      res.status === 429 ||
      data?.quotaFinished ||
      Number(data?.responseStatus) === 429 ||
      /MYMEMORY WARNING/i.test(translated)
    ) {
      throw new ServiceUnavailableException({
        message:
          'MyMemory daily free quota used up — set DEEPL_API_KEY for a real quota',
        code: 'TRANSLATION_QUOTA',
      });
    }
    if (Number(data?.responseStatus) !== 200) {
      // Asked to translate German to German it answers with an error text.
      if (/DISTINCT LANGUAGES/i.test(translated)) {
        return { text, sourceLang: lang };
      }
      throw new Error(`MyMemory status ${data?.responseStatus}`);
    }
    const sourceLang =
      data?.responseData?.detectedLanguage?.slice(0, 2).toLowerCase() ?? null;
    return { text: translated, sourceLang };
  }
}

/**
 * The language nearly every line was detected as. A German song with an
 * English hook still counts as German, so its hook is not "translated".
 */
function dominantLanguage(
  detected: Map<string, number>,
  lineCount: number,
): string | null {
  const top = [...detected.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!top) return null;
  return top[1] >= lineCount * 0.85 ? top[0] : null;
}

function toView(
  row: {
    lang: string;
    sourceLang: string | null;
    provider: string;
    version: number;
    lines: unknown;
    createdAt: Date;
  },
  currentVersion: number,
): TranslationView {
  return {
    lang: row.lang,
    sourceLang: row.sourceLang,
    provider: row.provider,
    version: row.version,
    stale: row.version !== currentVersion,
    lines: Array.isArray(row.lines)
      ? row.lines.map((l) => (typeof l === 'string' ? l : ''))
      : [],
    createdAt: row.createdAt,
  };
}
