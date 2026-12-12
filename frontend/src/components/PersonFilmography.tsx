import { useMemo, useState } from 'react'
import { PosterButton, type ImagePreview } from './Poster'
import {
  collectGenreOptions, compareCatalogNames, compareNullableNumbers,
  matchesCategory, matchesFilterSearch, matchesGenres, normalizeFilterSearch,
} from '../data/catalogFilters'
import type { GenreIdentity } from '../data/movieCatalog'
import type { PersonFilmographyItem } from '../data/personApi'
import { CatalogCategoryMenu, CatalogGenresMenu, CatalogIcon, CatalogMenu } from './CatalogControls'

const batchSize = 20
const libraryOptions = [['', 'Все произведения'], ['in', 'В моей библиотеке'], ['out', 'Вне библиотеки']]
const sortOptions = [
  ['rating-desc', 'TMDB по убыванию'], ['rating-asc', 'TMDB по возрастанию'],
  ['year-desc', 'Сначала новые'], ['year-asc', 'Сначала ранние'], ['title', 'Название А–Я'],
]
const initialFilters = { search: '', category: '', genres: [] as string[], allGenres: false, role: '', library: '', sort: 'rating-desc' }
const roleNames: Record<string, string> = {
  Director: 'Режиссёр', Producer: 'Продюсер', 'Executive Producer': 'Исполнительный продюсер',
  Screenplay: 'Сценарист', Writer: 'Сценарист', 'Director of Photography': 'Оператор',
  'Original Music Composer': 'Композитор',
}

type Entry = {
  key: string
  work: PersonFilmographyItem
  genreDetails: GenreIdentity[]
  roles: Set<string>
  credits: Set<string>
}
function collectEntries(items: PersonFilmographyItem[]) {
  const entries = new Map<string, Entry>()
  for (const work of items) {
    const key = `${work.mediaType}:${work.tmdbMovieId}`
    let entry = entries.get(key)
    if (!entry) {
      entry = {
        key, work, genreDetails: work.genreDetails?.length ? work.genreDetails : work.genres.map(name => ({ name })),
        roles: new Set(), credits: new Set(),
      }
      entries.set(key, entry)
    }
    const role = work.creditKind === 'cast'
      ? /\bvoice\b|озвуч/i.test(work.character ?? '') ? 'Озвучивание' : 'Актёр'
      : roleNames[work.job ?? ''] ?? work.job ?? work.department
    if (role) entry.roles.add(role)
    const credit = work.character || role
    if (credit) entry.credits.add(credit)
  }
  return Array.from(entries.values())
}

export function PersonFilmography({ items, onEnterRow, onLeaveRow, onOpenRow, onOpenPreview, onEnlargePoster, previewKey }: {
  items: PersonFilmographyItem[]
  onEnterRow: (anchor: HTMLElement, work: PersonFilmographyItem) => void
  onLeaveRow: () => void
  onOpenRow: (row: HTMLButtonElement, work: PersonFilmographyItem) => void
  onOpenPreview: (anchor: HTMLElement, trigger: HTMLButtonElement, work: PersonFilmographyItem) => void
  onEnlargePoster: (image: ImagePreview) => void
  previewKey?: string
}) {
  const [filters, setFilters] = useState(initialFilters)
  const [visibleCount, setVisibleCount] = useState(batchSize)
  const entries = useMemo(() => collectEntries(items), [items])
  const genres = useMemo(() => collectGenreOptions(entries.flatMap(entry => entry.genreDetails)), [entries])
  const [appliedGenres, setAppliedGenres] = useState(genres)
  if (appliedGenres !== genres) {
    setAppliedGenres(genres)
    const selection = genres.reconcileSelection(filters.genres)
    if (selection !== filters.genres) {
      setFilters({ ...filters, genres: selection })
      setVisibleCount(batchSize)
    }
  }
  const roles = Array.from(new Set(entries.flatMap((entry) => [...entry.roles]))).sort(compareCatalogNames)
  const search = normalizeFilterSearch(filters.search)
  const results = entries.filter(({ work, roles, genreDetails }) => {
    return matchesFilterSearch(search, [work.title, work.originalTitle])
      && matchesCategory(filters.category, work.mediaType, work.documentary)
      && (!filters.role || roles.has(filters.role))
      && (!filters.library || work.inLibrary === (filters.library === 'in'))
      && matchesGenres(genreDetails, filters, genres.keyFor)
  }).sort((a, b) => {
    let value = 0
    const direction = filters.sort.endsWith('asc') ? 1 : -1
    if (filters.sort.startsWith('rating')) value = compareNullableNumbers(a.work.voteAverage, b.work.voteAverage, direction)
    if (filters.sort.startsWith('year')) value = compareNullableNumbers(a.work.releaseYear, b.work.releaseYear, direction)
    return value || compareCatalogNames(a.work.title, b.work.title) || compareCatalogNames(a.key, b.key)
  })
  const shown = Math.min(visibleCount, results.length)
  const hasFilters = filters.search || filters.category || filters.genres.length ||
    filters.allGenres || filters.role || filters.library || filters.sort !== initialFilters.sort

  function change(next: Partial<typeof initialFilters>) {
    setFilters(current => ({ ...current, ...next }))
    setVisibleCount(batchSize)
  }

  function menu(key: 'role' | 'library' | 'sort', label: string, options: string[][]) {
    const selected = filters[key]
    return <CatalogMenu label={label} value={selected ? options.find(([id]) => id === selected)?.[1] : undefined}
      active={selected !== initialFilters[key]}>{close => options.map(([id, name]) => (
        <button type="button" key={id} aria-pressed={id === selected} onClick={() => { change({ [key]: id }); close() }}>
          {name}
        </button>
      ))}</CatalogMenu>
  }

  if (!entries.length) return <p>Фильмография пуста.</p>

  return (
    <>
      <div className="filmography-toolbar">
        <div className="filmography-search-row">
          <input type="search" aria-label="Поиск по фильмографии" placeholder="Поиск по фильмографии"
            value={filters.search} onChange={event => change({ search: event.target.value })} />
          <span role="status">Найдено {results.length} из {entries.length}</span>
        </div>
        <div className="filmography-filters">
          <CatalogCategoryMenu category={filters.category} change={category => change({ category })} />
          {genres.options.length > 0 && (
            <CatalogGenresMenu genres={genres.options}
              value={{ genres: filters.genres, allGenres: filters.allGenres }} change={change} />
          )}
          {menu('role', 'Участие', [['', 'Все функции'], ...roles.map(role => [role, role])])}
          {menu('library', 'В библиотеке', libraryOptions)}
          {menu('sort', 'Сортировка', sortOptions)}
          {!!hasFilters && <button type="button" className="catalog-reset" onClick={() => change(initialFilters)}>Сбросить</button>}
        </div>
      </div>
      {results.length === 0 && <p>Ничего не найдено.</p>}
      <div className="person-filmography">
        {results.slice(0, shown).map(({ key, work, credits }) => (
          <div key={key} className="filmography-row"
            onPointerEnter={event => {
              if (event.pointerType === 'mouse') onEnterRow(event.currentTarget, work)
            }}
            onPointerLeave={event => {
              if (event.pointerType === 'mouse') onLeaveRow()
            }}>
          <button type="button" className="filmography-item filmography-item-link"
            onClick={event => onOpenRow(event.currentTarget, work)}>
            <span className="filmography-poster-fallback">{work.posterUrl ? null : 'Нет постера'}</span>
            <span className="filmography-info">
              <strong>{work.title}</strong>
              <small>{work.releaseYear ?? 'Год неизвестен'} · {work.mediaType === 'tv' ? 'Сериал' : 'Фильм'}</small>
              {work.genres.length > 0 && <small>{work.genres.join(', ')}</small>}
              {credits.size > 0 && <small>{[...credits].join(' · ')}</small>}
              <span className="filmography-row-meta">
                <span className="filmography-row-rating" aria-label={`Рейтинг TMDB ${work.voteAverage ?? 'отсутствует'}`}>
                  {work.voteAverage === null ? '—' : `★ ${work.voteAverage.toFixed(1)}`}
                </span>
                {work.inLibrary && <span role="img" aria-label="В библиотеке" title="В библиотеке"><CatalogIcon name="book" /></span>}
              </span>
            </span>
            <span className="filmography-row-arrow" aria-hidden="true">›</span>
          </button>
          {work.posterUrl && <PosterButton src={work.posterUrl} title={work.title} context="filmography"
            className="image-zoom-button filmography-poster-button" onEnlarge={onEnlargePoster} />}
          <button type="button" className="filmography-preview-trigger"
            aria-label={`Предпросмотр: ${work.title}`} aria-haspopup="dialog"
            aria-expanded={previewKey === key} title="Предпросмотр"
            onClick={event => {
              const trigger = event.currentTarget
              if (trigger.parentElement) onOpenPreview(trigger.parentElement, trigger, work)
            }}>
            <CatalogIcon name="eye" />
          </button>
          </div>
        ))}
      </div>
      {results.length > 0 && <div className="filmography-pagination">
        <span role="status">Показано {shown} из {results.length}</span>
        {shown < results.length && <button type="button" className="catalog-trigger"
          onClick={() => setVisibleCount(count => count + batchSize)}>Показать ещё</button>}
      </div>}
    </>
  )
}
