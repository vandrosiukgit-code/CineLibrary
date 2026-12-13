import type {
  AvailabilityStatus,
  GenreIdentity,
  MovieCredit,
  MovieRecord,
  MovieUserDataUpdate,
} from './movieCatalog'

const API_URL = '/api/movies'

export type LibraryFilter =
  | 'all'
  | 'high-rated'
  | 'rewatch'
  | 'disliked'
  | 'unrated'
  | 'untagged'

export type LibrarySort =
  | 'release_desc'
  | 'release_asc'
  | 'title_asc'
  | 'rating_desc'

export interface LibraryOptions {
  genre: string
  sort: LibrarySort
  availability?: AvailabilityStatus | ''
  personalLibrary?: boolean
  includeMedia?: boolean
}

export type TmdbGenreDictionary = Record<'movie' | 'tv', { id: number; name: string; canonicalName?: string }[]>

export interface MovieView {
  mediaType: 'movie' | 'tv' | null
  documentary: boolean
  tmdbRating: number | null
  inLibrary: boolean
  hasPersonalMarks: boolean
  id: number
  tmdbId: number | null
  title: string
  originalTitle: string
  year: number
  genre: string
  genres: string[]
  genreDetails: GenreIdentity[]
  rating: number | null
  ratingSource: 'IMDb' | 'TMDB' | null
  poster: string | null
  overview: string
  director: MovieCredit | null
  actors: MovieCredit[]
  people: MovieCredit[]
  availability: AvailabilityStatus
  watched: boolean
  personalRating: number | null
  feedbackTags: string[]
  feedbackTagCodes: string[]
  comment: string
  isNew: boolean
  inWishlist: boolean
}

export function toMovieView(movie: MovieRecord): MovieView {
  const sourceTypes = new Set<'movie' | 'tv'>()
  for (const { sourceUrl } of movie.sources) {
    const match = /^https?:\/\/(?:(?:www|api)\.)?themoviedb\.org\/(?:3\/)?(movie|tv)\/(\d+)\b/i.exec(sourceUrl)
    if (match && Number(match[2]) === movie.tmdbId) {
      sourceTypes.add(match[1].toLowerCase() === 'tv' ? 'tv' : 'movie')
    }
  }
  return {
    mediaType: sourceTypes.size === 1 ? [...sourceTypes][0] : null,
    documentary: movie.genres.some(g => [g.canonicalName, g.displayName].some(name => /^(documentary|документальный|документальное кино)$/i.test(name))),
    tmdbRating: movie.tmdbRating,
    inLibrary: movie.inLibrary,
    hasPersonalMarks: movie.hasPersonalMarks,
    id: movie.id,
    tmdbId: movie.tmdbId,
    title: movie.title,
    originalTitle: movie.originalTitle,
    year: movie.releaseYear,
    genre: movie.genres[0]?.displayName ?? 'Без жанра',
    genres: movie.genres.map((genre) => genre.displayName),
    genreDetails: movie.genres.map(({ displayName, canonicalName, tmdbId }) => ({
      name: displayName, canonicalName, tmdbId,
    })),
    rating: movie.imdbRating ?? movie.tmdbRating,
    ratingSource: movie.imdbRating !== null ? 'IMDb' : movie.tmdbRating !== null ? 'TMDB' : null,
    poster: movie.posterUrl,
    overview: movie.overview,
    director:
      movie.credits.find((credit) => credit.creditType === 'director') ?? null,
    actors: movie.credits.filter((credit) => credit.creditType === 'actor'),
    people: movie.credits,
    availability: movie.availability,
    watched: movie.userData.watched,
    personalRating: movie.userData.personalRating,
    feedbackTags: movie.userData.tags,
    feedbackTagCodes: movie.userData.tagCodes,
    comment: movie.userData.comment,
    isNew: movie.isNew,
    inWishlist: movie.userData.inWishlist,
  }
}

export interface TasteTagDefinition {
  code: string
  label: string
  category: 'viewing' | 'emotion' | 'strength' | 'weakness' | 'outcome'
  sentiment: -1 | 0 | 1
  sortOrder: number
}

export interface DownloadRequest {
  id: number
  tmdbMovieId: number
  localMovieId: number | null
  title: string
  internationalTitle: string | null
  fileName: string | null
  telegramMessageId: number | null
  status: 'requested' | 'completed' | 'cancelled'
  requestedAt: string
}

export interface TelegramSettings {
  configured: boolean
  chatId: string | null
  updatedAt: string | null
}

type TelegramChatType = 'private' | 'group' | 'supergroup' | 'channel'

export interface TelegramChat {
  chatId: string
  label: string
  type: TelegramChatType
}

export interface TelegramRecipient {
  chatId: string
  name: string | null
  username: string | null
  type: TelegramChatType
}

export async function lookupTelegramRecipient(chatId: string, botToken: string, signal: AbortSignal): Promise<TelegramRecipient> {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  if (botToken) headers.set('X-Telegram-Bot-Token', botToken)
  const response = await fetch(`${API_URL}/telegram-settings/recipient`, {
    method: 'POST', headers, signal, body: JSON.stringify({ chatId }),
  })
  if (!response.ok) throw new Error('Не удалось определить получателя')
  return (await response.json()) as TelegramRecipient
}

export interface APICredentialsSettings {
  replicateConfigured: boolean
  tmdbConfigured: boolean
  updatedAt: string | null
}

async function readApiError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => null)) as
    | { detail?: string }
    | null
  return new Error(body?.detail || fallback)
}

export async function loadTelegramSettings(): Promise<TelegramSettings> {
  const response = await fetch(`${API_URL}/telegram-settings`)
  if (!response.ok) throw await readApiError(response, 'Не удалось загрузить настройки')
  return (await response.json()) as TelegramSettings
}

export async function saveTelegramSettings(input: {
  botToken?: string
  chatId: string
}): Promise<TelegramSettings> {
  const response = await fetch(`${API_URL}/telegram-settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw await readApiError(response, 'Не удалось сохранить настройки')
  return (await response.json()) as TelegramSettings
}

export async function testTelegramSettings(): Promise<void> {
  const response = await fetch(`${API_URL}/telegram-settings/test`, {
    method: 'POST',
  })
  if (!response.ok) throw await readApiError(response, 'Тестовое сообщение не отправлено')
}

export async function findTelegramChats(botToken?: string): Promise<TelegramChat[]> {
  const response = await fetch(`${API_URL}/telegram-settings/chats`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(botToken ? { botToken } : {}),
  })
  if (!response.ok) throw await readApiError(response, 'Не удалось найти чат')
  return (await response.json()) as TelegramChat[]
}

export interface ExternalIntegration {
  id: string
  name: string
  description: string
  documentationUrl: string
  credentialsUrl: string
  configured: boolean
  credentialFields: { id: string; label: string; type: 'password'; required: boolean }[]
}

export async function loadIntegrations(): Promise<ExternalIntegration[]> {
  const response = await fetch('/api/settings/integrations')
  if (!response.ok) throw new Error('Не удалось получить список сервисов')
  return response.json()
}

export async function submitIntegration(id: string, fields: Record<string, string>, check: boolean) {
  const url = '/api/settings/integrations/' + encodeURIComponent(id)
  const response = await fetch(check ? url + '/check' : url, {
    method: check ? 'POST' : 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  })
  if (!response.ok) throw await readApiError(response, 'Не удалось выполнить запрос')
}

export async function loadAPICredentials(): Promise<APICredentialsSettings> {
  const response = await fetch('/api/settings/api-credentials')
  if (!response.ok) throw await readApiError(response, 'Не удалось загрузить API-ключи')
  return (await response.json()) as APICredentialsSettings
}

export async function saveAPICredentials(input: {
  replicateApiToken?: string
  tmdbReadAccessToken?: string
}): Promise<APICredentialsSettings> {
  const response = await fetch('/api/settings/api-credentials', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw await readApiError(response, 'Не удалось сохранить API-ключи')
  return (await response.json()) as APICredentialsSettings
}

export async function loadDownloadRequests(
  signal?: AbortSignal,
): Promise<DownloadRequest[]> {
  const response = await fetch(`${API_URL}/download-requests`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить запросы на загрузку')
  return (await response.json()) as DownloadRequest[]
}

export async function requestMovieDownload(input: {
  tmdbMovieId: number
  localMovieId: number | null
  title: string
}): Promise<DownloadRequest> {
  const response = await fetch(`${API_URL}/download-requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw new Error('Не удалось отправить запрос на загрузку')
  return (await response.json()) as DownloadRequest
}

export interface DownloadReviewItem {
  tmdbMovieId: number
  cl: string
  token: string
}

export type DownloadReviewDecision = 'found' | 'resend'

export function hasBlockingDownloadRequest(
  activeIds: ReadonlySet<number>, tmdbId: number, availability: AvailabilityStatus | null | undefined,
): boolean {
  return activeIds.has(tmdbId) && availability !== 'downloading' && availability !== 'interrupted'
}

export class DownloadDeliveryError extends Error {
  readonly deliveredTmdbIds: number[]
  readonly reviewRequired: DownloadReviewItem[]

  constructor(message: string, deliveredTmdbIds: number[], reviewRequired: DownloadReviewItem[]) {
    super(message)
    this.deliveredTmdbIds = deliveredTmdbIds
    this.reviewRequired = reviewRequired
  }
}

async function readDownloadError(response: Response): Promise<DownloadDeliveryError> {
  const body = (await response.json().catch(() => null)) as
    | { detail?: string | { message?: string; deliveredTmdbIds?: number[]; reviewRequired?: DownloadReviewItem[] } }
    | null
  const detail = body?.detail
  const structured = typeof detail === 'object' ? detail : undefined
  return new DownloadDeliveryError(
    (typeof detail === 'string' ? detail : structured?.message) || 'Не удалось обработать заявку. Попробуйте ещё раз.',
    structured?.deliveredTmdbIds ?? [],
    structured?.reviewRequired ?? [],
  )
}

async function sendDownloadRequest<T>(url: string, body: object): Promise<T> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 120_000)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) throw await readDownloadError(response)
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof DownloadDeliveryError && !controller.signal.aborted) throw error
    throw new DownloadDeliveryError(
      'Ответ сервера не получен. Проверьте Telegram перед повтором.', [], [],
    )
  } finally {
    clearTimeout(timeout)
  }
}

type DownloadResponse = { movie: MovieRecord; downloadRequest: DownloadRequest }

export async function requestMoviesByTmdb(
  tmdbMovieIds: number[],
  options?: { preferPosters: boolean },
): Promise<DownloadResponse[]> {
  return sendDownloadRequest(`${API_URL}/download-requests/by-tmdb`, { tmdbMovieIds, ...options })
}

export async function reviewDownload(
  attempt: DownloadReviewItem, decision: DownloadReviewDecision, preferPosters = false,
): Promise<DownloadResponse> {
  return sendDownloadRequest(`${API_URL}/download-requests/${attempt.tmdbMovieId}/review`, {
    token: attempt.token, decision, preferPosters,
  })
}

export async function loadTasteTags(
  signal?: AbortSignal,
): Promise<TasteTagDefinition[]> {
  const response = await fetch(`${API_URL}/taste-tags`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить теги впечатлений')
  return (await response.json()) as TasteTagDefinition[]
}

export async function loadGenres(signal?: AbortSignal): Promise<string[]> {
  const response = await fetch(`${API_URL}/genres?personalLibrary=true`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить жанры')
  return (await response.json()) as string[]
}

export async function loadTmdbGenres(signal: AbortSignal): Promise<TmdbGenreDictionary> {
  const response = await fetch(`${API_URL}/tmdb-genres`, { signal })
  if (!response.ok) throw await readApiError(response, 'Не удалось загрузить справочник жанров TMDB')
  return (await response.json()) as TmdbGenreDictionary
}

export async function loadMovies(
  search: string,
  filter: LibraryFilter,
  options: LibraryOptions,
  signal?: AbortSignal,
): Promise<MovieView[]> {
  const parameters = new URLSearchParams()
  parameters.set('personalLibrary', String(options.personalLibrary ?? true))
  if (options.includeMedia) parameters.set('includeMedia', 'true')
  if (search.trim()) parameters.set('search', search.trim())
  if (filter === 'high-rated') parameters.set('personalRatingMin', '4')
  if (filter === 'rewatch') parameters.set('tagCode', 'outcome:rewatch')
  if (filter === 'disliked') parameters.set('personalRatingMax', '2')
  if (filter === 'unrated') parameters.set('hasPersonalRating', 'false')
  if (filter === 'untagged') parameters.set('hasTasteTags', 'false')
  if (options.genre) parameters.set('genre', options.genre)
  if (options.availability) parameters.set('availability', options.availability)
  parameters.set('sort', options.sort)

  const query = parameters.size > 0 ? `?${parameters}` : ''
  const response = await fetch(`${API_URL}${query}`, { signal })
  if (!response.ok) throw new Error('Не удалось загрузить фильмы')
  return ((await response.json()) as MovieRecord[]).map(toMovieView)
}

export async function saveUserData(
  movieId: number,
  changes: MovieUserDataUpdate,
): Promise<MovieView> {
  const response = await fetch(`${API_URL}/${movieId}/user-data`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  })
  if (!response.ok) throw new Error('Не удалось сохранить личные отметки')
  return toMovieView((await response.json()) as MovieRecord)
}
