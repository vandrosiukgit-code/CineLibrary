import type { MovieView } from './movieApi'
import type { AvailabilityStatus, GenreIdentity } from './movieCatalog'

export const availabilityLabels = {
  available: 'На диске',
  downloading: 'Загружается',
  missing: 'Нет на диске',
}

export const availabilityDescriptions = {
  available: 'В медиатеке зарегистрирована готовая копия.',
  downloading: 'В медиатеке зарегистрирована незавершённая копия.',
  missing: 'В каталоге нет сведений о копии в медиатеке.',
}

export const watchLabels = { yes: 'Посмотрел', no: 'Хочу посмотреть' }

export function catalogAvailability(status: AvailabilityStatus) {
  return status === 'interrupted' ? 'missing' : status
}
export const marksLabels = { yes: 'Отметки есть', no: 'Нет отметок' }
export const marksDescription = 'Личная оценка, теги или комментарий.'

export const sortGroups = [
  ['Персональные оценки', ['rating_desc', 'Лучшие по моей оценке'], ['rating_asc', 'Худшие по моей оценке']],
  ['Персональные отметки', ['marks_desc', 'Сначала с отметками'], ['marks_asc', 'Сначала без отметок']],
  ['Рейтинг TMDB', ['tmdb_desc', 'TMDB по убыванию'], ['tmdb_asc', 'TMDB по возрастанию']],
  ['Название', ['title_asc', 'По алфавиту А–Я'], ['title_desc', 'По алфавиту Я–А']],
] as const

export type CatalogSort = typeof sortGroups[number][1 | 2][0]
export const sortKey = 'cinelibrary.owner.1.catalog.sort'
export function savedSort(): CatalogSort {
  try {
    const value = localStorage.getItem(sortKey)
    for (const [, a, b] of sortGroups) for (const [id] of [a, b]) if (id === value) return id
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 'rating_desc'
}
export const compareCatalogNames = new Intl.Collator('ru', { sensitivity: 'base', numeric: true }).compare

export function compareNullableNumbers(a: number | null, b: number | null, direction: number) {
  if (a === null) return b === null ? 0 : 1
  if (b === null) return -1
  return (a - b) * direction
}

export function compareMovies(a: MovieView, b: MovieView, sort: CatalogSort) {
  const titleOrder = compareCatalogNames(a.title, b.title)
  const direction = sort.endsWith('_asc') ? 1 : -1
  if (sort.startsWith('title')) return direction * titleOrder || a.id - b.id
  const value = (m: MovieView) => sort.startsWith('marks') ? Number(m.hasPersonalMarks)
    : sort.startsWith('tmdb') ? m.tmdbRating : m.personalRating
  return compareNullableNumbers(value(a), value(b), direction) || titleOrder || a.id - b.id
}

export const personalRatings = [1, 2, 3, 4, 5] as const
export type PersonalRatingChoice = typeof personalRatings[number] | null

export interface TmdbRatingFilter {
  min: number | null
  max: number | null
  includeUnrated: boolean
}

export const initialFilters = {
  category: '', genres: [] as string[], allGenres: false, availability: '', watch: '',
  rating: [] as readonly PersonalRatingChoice[],
  tmdb: { min: null, max: null, includeUnrated: false } as TmdbRatingFilter,
}
export type Filters = typeof initialFilters

export function matchesPersonalRating(rating: number | null, selected: readonly PersonalRatingChoice[]) {
  return selected.length === 0 || selected.some(value => value === rating)
}

export function matchesTmdbRating(rating: number | null, { min, max, includeUnrated }: TmdbRatingFilter) {
  if (min === null && max === null) return !includeUnrated || rating === null
  if (rating === null) return includeUnrated
  return (min === null || rating >= min) && (max === null || rating <= max)
}

export function normalizeFilterSearch(search: string) {
  return search.trim().toLocaleLowerCase('ru')
}

export function matchesFilterSearch(needle: string, values: string[]) {
  return !needle || values.some(value => value.toLocaleLowerCase('ru').includes(needle))
}

export function matchesCategory(category: string, mediaType: MovieView['mediaType'], documentary: boolean) {
  return !category
    || (category === 'tv' && mediaType === 'tv')
    || (category === 'doc' && documentary && mediaType !== null)
    || (category === 'movie' && mediaType === 'movie' && !documentary)
}

export interface GenreOption {
  key: string
  name: string
}

const normalizeGenreName = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru')
const genreKey = (genre: GenreIdentity) => genre.tmdbId == null
  ? `name:${normalizeGenreName(genre.canonicalName?.trim() || genre.name)}`
  : `tmdb:${genre.tmdbId}`

export function collectGenreOptions(genres: GenreIdentity[]) {
  const aliases = new Map<string, Set<string>>()
  const namesFor = (genre: GenreIdentity) => [genre.canonicalName, genre.name]
    .flatMap(name => name ? [normalizeGenreName(name)] : [])
  for (const genre of genres) {
    if (genre.tmdbId == null) continue
    for (const name of namesFor(genre)) {
      if (!name) continue
      const keys = aliases.get(name) ?? new Set()
      keys.add(genreKey(genre))
      aliases.set(name, keys)
    }
  }

  const keyFor = (genre: GenreIdentity) => {
    if (genre.tmdbId != null) return genreKey(genre)
    const candidates = new Set(namesFor(genre).flatMap(name => [...(aliases.get(name) ?? [])]))
    return candidates.size === 1 ? [...candidates][0] : genreKey(genre)
  }

  const unique = new Map<string, GenreOption>()
  const resolvedLegacyKeys = new Map<string, Set<string>>()
  for (const genre of genres) {
    const name = genre.name.trim().replace(/\s+/g, ' ')
    if (!name) continue
    const key = keyFor(genre)
    if (!unique.has(key) || genre.tmdbId != null) unique.set(key, { key, name })
    if (genre.tmdbId == null) {
      const legacy = genreKey(genre)
      const candidates = resolvedLegacyKeys.get(legacy) ?? new Set<string>()
      candidates.add(key)
      resolvedLegacyKeys.set(legacy, candidates)
    }
  }
  const options = [...unique.values()]
  const counts = new Map<string, number>()
  for (const { name } of options) {
    const normalized = normalizeGenreName(name)
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
  }
  return {
    keyFor,
    reconcileSelection(selected: string[]) {
      const next = new Set<string>()
      for (const key of selected) {
        if (unique.has(key)) {
          next.add(key)
        } else if (key.startsWith('name:')) {
          const candidates = resolvedLegacyKeys.get(key) ?? aliases.get(key.slice(5))
          if (candidates?.size === 1) next.add([...candidates][0])
        }
      }
      const keys = [...next]
      return keys.length === selected.length && keys.every((key, index) => key === selected[index]) ? selected : keys
    },
    options: options.map(({ key, name }) => ({
      key,
      name: (counts.get(normalizeGenreName(name)) ?? 0) > 1
        ? `${name} (${key.startsWith('tmdb:') ? 'TMDB ' + key.slice(5) : key.slice(5)})`
        : name,
    })).sort((a, b) => compareCatalogNames(a.name, b.name) || compareCatalogNames(a.key, b.key)),
  }
}

export function matchesGenres(
  genres: GenreIdentity[], filter: Pick<Filters, 'genres' | 'allGenres'>, keyFor = genreKey,
) {
  if (!filter.genres.length) return true
  const keys = new Set(genres.map(keyFor))
  const hasGenre = (key: string) => keys.has(key)
  return filter.allGenres ? filter.genres.every(hasGenre) : filter.genres.some(hasGenre)
}

export type CatalogSearchFields = { title: boolean; people: boolean }

export function matchesCatalog(
  m: MovieView, f: Filters, search: string, keyFor = genreKey,
  fields: CatalogSearchFields = { title: true, people: true },
) {
  const needle = normalizeFilterSearch(search)
  return (!needle
    || (fields.title && matchesFilterSearch(needle, [m.title, m.originalTitle]))
    || (fields.people && matchesFilterSearch(needle, m.people.flatMap(p => [p.displayName, p.canonicalName]))))
    && matchesCategory(f.category, m.mediaType, m.documentary)
    && matchesGenres(m.genreDetails, f, keyFor)
    && (!f.availability || catalogAvailability(m.availability) === f.availability)
    && (!f.watch || m.watched === (f.watch === 'yes'))
    && matchesPersonalRating(m.personalRating, f.rating)
    && matchesTmdbRating(m.tmdbRating, f.tmdb)
}
