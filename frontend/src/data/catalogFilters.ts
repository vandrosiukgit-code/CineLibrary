import type { MovieView } from './movieApi'

export const availabilityLabels = {
  available: 'На диске',
  downloading: 'Загружается',
  interrupted: 'Загрузка не завершена',
  missing: 'Нет на диске',
}

export const availabilityDescriptions = {
  available: 'В медиатеке зарегистрирована готовая копия.',
  downloading: 'В медиатеке зарегистрирована незавершённая копия.',
  interrupted: 'Ранее обнаруженная загрузка исчезла или оставила неполную копию.',
  missing: 'В каталоге нет сведений о копии в медиатеке.',
}

export const watchLabels = { yes: 'Посмотрел', no: 'Хочу посмотреть' }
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
export function compareMovies(a: MovieView, b: MovieView, sort: CatalogSort) {
  const titleOrder = compareCatalogNames(a.title, b.title)
  const direction = sort.endsWith('_asc') ? 1 : -1
  if (sort.startsWith('title')) return direction * titleOrder || a.id - b.id
  const value = (m: MovieView) => sort.startsWith('marks') ? Number(m.hasPersonalMarks)
    : sort.startsWith('tmdb') ? m.tmdbRating : m.personalRating
  const x = value(a), y = value(b)
  return Number(x === null) - Number(y === null) || direction * ((x ?? 0) - (y ?? 0)) || titleOrder || a.id - b.id
}

export const initialFilters = {
  category: '', genres: [] as string[], allGenres: false, availability: '', watch: '', marks: '',
  rating: null as number | null, tmdb: null as number | null,
}
export type Filters = typeof initialFilters
export function matchesCatalog(m: MovieView, f: Filters, search: string) {
  const needle = search.trim().toLocaleLowerCase('ru')
  return (!needle || [m.title, m.originalTitle, ...m.people.flatMap(p => [p.displayName, p.canonicalName])]
    .some(s => s.toLocaleLowerCase('ru').includes(needle)))
    && (!f.category || (f.category === 'tv' && m.mediaType === 'tv')
      || (f.category === 'doc' && m.documentary && m.mediaType !== null)
      || (f.category === 'movie' && m.mediaType === 'movie' && !m.documentary))
    && (!f.genres.length || (f.allGenres ? f.genres.every(g => m.genres.includes(g)) : f.genres.some(g => m.genres.includes(g))))
    && (!f.availability || m.availability === f.availability)
    && (!f.watch || m.watched === (f.watch === 'yes'))
    && (!f.marks || m.hasPersonalMarks === (f.marks === 'yes'))
    && (f.rating === null || (m.personalRating !== null && m.personalRating >= f.rating))
    && (f.tmdb === null || (m.tmdbRating !== null && m.tmdbRating >= f.tmdb))
}
