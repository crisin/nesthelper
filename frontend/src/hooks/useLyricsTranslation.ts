import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import api from '../services/api'
import type { LyricsTranslationResponse } from '../types'
import { useSettingsStore } from '../stores/settingsStore'
import { describeError } from '../lib/errors'

export const LANG_LABELS: Record<string, string> = {
  de: 'Deutsch',
  en: 'Englisch',
  es: 'Spanisch',
  fr: 'Französisch',
  it: 'Italienisch',
  pt: 'Portugiesisch',
  nl: 'Niederländisch',
  tr: 'Türkisch',
  pl: 'Polnisch',
  ru: 'Russisch',
  ja: 'Japanisch',
  ko: 'Koreanisch',
  sv: 'Schwedisch',
}

/**
 * The translation of a song's lyrics into the user's language
 * (`viewer.translateTo`). Shared across users and cached on the server, so the
 * first person to ask pays the wait and everyone else gets it instantly.
 *
 * With `enabled`, a missing or outdated translation is requested once
 * automatically; `lyricsVersion` makes that happen again after an edit.
 */
export function useLyricsTranslation(
  spotifyId: string | undefined,
  enabled: boolean,
  lyricsVersion?: number,
) {
  const queryClient = useQueryClient()
  const lang = useSettingsStore((s) => s.viewer.translateTo)
  const key = ['lyrics-translation', spotifyId, lang]

  const query = useQuery<LyricsTranslationResponse>({
    queryKey: key,
    queryFn: () =>
      api
        .get<LyricsTranslationResponse>(`/songs/${spotifyId}/lyrics/translation`, { params: { lang } })
        .then((r) => r.data),
    enabled: enabled && !!spotifyId,
    staleTime: 5 * 60_000,
  })

  const create = useMutation({
    mutationFn: (force: boolean) =>
      api
        .post<LyricsTranslationResponse>(`/songs/${spotifyId}/lyrics/translation`, { lang, force })
        .then((r) => r.data),
    onSuccess: (data) => queryClient.setQueryData(key, data),
  })

  const translation = query.data?.translation ?? null
  const outdated =
    !!translation &&
    (translation.stale || (lyricsVersion !== undefined && translation.version !== lyricsVersion))
  const missing = query.isSuccess && (!translation || outdated)

  // Ask once per song/language/version — a failed attempt must not loop.
  const attempted = useRef<string | null>(null)
  const attemptKey = `${spotifyId}:${lang}:${lyricsVersion ?? ''}`
  const { mutate, isPending } = create
  useEffect(() => {
    if (!enabled || !spotifyId || !missing || isPending) return
    if (attempted.current === attemptKey) return
    attempted.current = attemptKey
    mutate(false)
  }, [enabled, spotifyId, missing, isPending, attemptKey, mutate])

  const quota =
    isAxiosError(create.error) &&
    (create.error.response?.data as { code?: string } | undefined)?.code === 'TRANSLATION_QUOTA'

  return {
    lang,
    /** Index i belongs to lineNumber i + 1. Null while there is nothing usable. */
    lines: translation && !outdated ? translation.lines : null,
    /** The lyrics already are in the target language. */
    sameLanguage: !!translation && translation.sourceLang === lang,
    sourceLang: translation?.sourceLang ?? null,
    provider: query.data?.provider ?? null,
    isLoading: enabled && (query.isLoading || create.isPending),
    error: create.error
      ? quota
        ? 'Übersetzungs-Kontingent für heute aufgebraucht.'
        : describeError(create.error, 'Übersetzung fehlgeschlagen')
      : null,
    retry: () => create.mutate(true),
  }
}
