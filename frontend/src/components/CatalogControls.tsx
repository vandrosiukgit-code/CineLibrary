import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  availabilityLabels, initialFilters, personalRatings, sortGroups, sortKey, watchLabels,
  type CatalogSearchFields, type CatalogSort, type Filters, type GenreOption,
} from '../data/catalogFilters'
import './CatalogControls.css'

const icons = {
  film: 'M3 5h18v14H3zM7 5v14m10-14v14M3 10h4m-4 4h4m10-4h4m-4 4h4',
  marked: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Zm-14 0 3 3 6-7',
  empty: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12h8',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  book: 'M12 6c-2-2-5-3-9-2v15c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2Zm0 0v15',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
}
export function CatalogIcon({name}: {name: keyof typeof icons}) {
  return <svg className="catalog-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={icons[name]}/></svg>
}
export function CatalogMenu({ label, value, description, active, children }: {
  label: string; value?: string; description?: string; active?: boolean; children: (close: () => void) => ReactNode
}) {
  const id = useId(), panel = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const reposition = () => {
      const el = panel.current, anchor = button.current
      if (!el || !anchor) return
      const rect = anchor.getBoundingClientRect()
      const below = innerHeight - rect.bottom - 12, above = rect.top - 12
      const up = below < Math.min(360, el.scrollHeight) && above > below
      el.style.minWidth = Math.min(innerWidth - 16, rect.width) + 'px'
      el.style.maxHeight = Math.max(44, Math.min(360, up ? above : below)) + 'px'
      el.style.left = Math.max(8, Math.min(rect.left, innerWidth - el.offsetWidth - 8)) + 'px'
      el.style.top = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8,
        up ? rect.top - el.offsetHeight - 4 : rect.bottom + 4)) + 'px'
    }
    reposition()
    panel.current?.querySelector<HTMLElement>('button,input')?.focus({preventScroll:true})
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open])
  const close = () => { panel.current?.hidePopover(); button.current?.focus() }
  return <div className="catalog-field">
    <button type="button" className={active ? 'catalog-trigger active' : 'catalog-trigger'} ref={button}
      popoverTarget={id} aria-expanded={open} aria-label={value ? label + ': ' + (description || value) : label} title={description || value || label}>
      <span>{value || label}</span><span aria-hidden="true">▾</span>
    </button>
    <div popover="auto" className="catalog-popover" ref={panel} id={id} aria-label={label}
      onToggle={event => setOpen(event.newState === 'open')}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
      {children(close)}
    </div></div>
}

export function CatalogSortMenu({ sort, change, includeMarks = true }: {
  sort: CatalogSort; change: (s: CatalogSort) => void; includeMarks?: boolean
}) {
  const groups = sortGroups.filter(([, a]) => includeMarks || !a[0].startsWith('marks'))
  const options = groups.flatMap(([, a, b]) => [a, b])
  return <CatalogMenu label="Сортировка" value={options.find(([id]) => id === sort)?.[1]}>{close =>
    groups.map(([heading, a, b]) => <section key={heading}><strong>{heading}</strong>
      {[a, b].map(([id, name]) => <button key={id} aria-pressed={id === sort} onClick={() => { change(id); close() }}>{name}</button>)}
    </section>)}</CatalogMenu>
}

export function CatalogCategoryMenu({ category, change }: {
  category: Filters['category']; change: (category: Filters['category']) => void
}) {
  const options = [
    ['', 'Все категории'],
    ['movie', 'Художественные фильмы'],
    ['tv', 'Сериалы'],
    ['doc', 'Документальное кино'],
  ]
  return (
    <CatalogMenu label="Категория" active={!!category} value={options.find(([id]) => id && id === category)?.[1]}>
      {close => options.map(([id, name]) => (
        <button key={id} aria-pressed={category === id} onClick={() => { change(id); close() }}>{name}</button>
      ))}
    </CatalogMenu>
  )
}

export function CatalogGenresMenu({ genres, value, change }: {
  genres: GenreOption[]
  value: Pick<Filters, 'genres' | 'allGenres'>
  change: (value: Pick<Filters, 'genres' | 'allGenres'>) => void
}) {
  const selected = value.genres
  const selectedNames = selected.map(key => genres.find(genre => genre.key === key)?.name ?? 'Недоступный жанр')
  const mode = value.allGenres ? 'Все выбранные (И)' : 'Любой выбранный (ИЛИ)'
  return (
    <CatalogMenu
      label="Жанры"
      active={!!selected.length}
      value={selected.length > 1 ? 'Жанры: ' + selected.length : selectedNames[0]}
      description={selected.length > 1 ? [selectedNames.join(', '), mode].join(' · ') : selectedNames[0]}
    >
      {() => <>
        <button onClick={() => change({ genres: [], allGenres: false })}>Все жанры</button>
        <label>
          <input type="checkbox" checked={value.allGenres}
            onChange={event => change({ ...value, allGenres: event.target.checked })} />
          Все выбранные (И)
        </label>
        <small>{value.allGenres ? 'Совпадают все жанры' : 'Совпадает любой жанр (ИЛИ)'}</small>
        {genres.map(({ key, name }) => (
          <label key={key}>
            <input type="checkbox" checked={selected.includes(key)} onChange={event => change({
              ...value,
              genres: event.target.checked ? [...selected, key] : selected.filter(item => item !== key),
            })} />
            {name.charAt(0).toLocaleUpperCase('ru') + name.slice(1)}
          </label>
        ))}
      </>}
    </CatalogMenu>
  )
}

export function CatalogControls({ f, change, genres, search, setSearch, searchFields, setSearchFields, sort, setSort }: {
  f: Filters; change: (f: Filters) => void; genres: GenreOption[]; search: string; setSearch: (s: string) => void
  searchFields: CatalogSearchFields; setSearchFields: (fields: CatalogSearchFields) => void
  sort: CatalogSort; setSort: (s: CatalogSort) => void
}) {
  function single(key: 'availability'|'watch', label: string, options: [string, string, (keyof typeof icons)?, string?][]) {
    return <CatalogMenu label={label} active={!!f[key]} value={options.find(([id]) => id && id === f[key])?.[1]}>{close =>
      options.map(([id, name, icon, tone]) => <button key={id} aria-pressed={f[key] === id} onClick={() => { change({...f,[key]:id}); close() }}>
        {icon && <span className={tone}><CatalogIcon name={icon}/></span>}{name}
      </button>)}</CatalogMenu>
  }
  const minInput = useRef<HTMLInputElement>(null), maxInput = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const errorId = useId()
  const { min, max, includeUnrated } = f.tmdb
  const range = min !== null && max !== null ? (min === max ? String(min) : min + '–' + max)
    : min !== null ? 'от ' + min : max !== null ? 'до ' + max : ''
  const tmdbSummary = [range, includeUnrated && 'без рейтинга'].filter(Boolean).join(', ')
  const choices = [...personalRatings].reverse()
  const selected = [...choices, null].filter(value => f.rating.includes(value))
  const ratings = [selected.length && 'Моя: ' + selected.map(value => value ?? 'без оценки').join(', '),
    tmdbSummary && 'TMDB: ' + tmdbSummary].filter(Boolean).join(' · ')

  function updateBounds() {
    const lower = minInput.current!, upper = maxInput.current!
    const inputs = [lower, upper]
    const min = lower.value === '' ? null : lower.valueAsNumber
    const max = upper.value === '' ? null : upper.valueAsNumber
    const message = inputs.some(input => input.validity.badInput || input.validity.rangeOverflow || input.validity.rangeUnderflow)
      ? 'Введите число от 0 до 10.' : min !== null && max !== null && min > max ? 'Значение «От» больше значения «До».' : ''
    setError(message)
    if (!message) change({ ...f, tmdb: { ...f.tmdb, min, max } })
  }
  function resetBounds() {
    if (minInput.current) minInput.current.value = ''
    if (maxInput.current) maxInput.current.value = ''
    setError('')
  }
  return <div className="catalog-controls"><div className="catalog-search-row">
    <div className="catalog-search-field">
      <label><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg>
        <input aria-label="Поиск фильмов" type="search" placeholder="Поиск фильмов"
          value={search} onChange={e => setSearch(e.target.value)} />
      </label>
      <div className="catalog-search-options" role="group" aria-label="Область поиска">
        <label><input type="checkbox" checked={searchFields.title} disabled={!searchFields.people}
          onChange={e => setSearchFields({ ...searchFields, title: e.target.checked })} />По названию фильма</label>
        <label><input type="checkbox" checked={searchFields.people} disabled={!searchFields.title}
          onChange={e => setSearchFields({ ...searchFields, people: e.target.checked })} />По людям</label>
      </div>
    </div>
    <CatalogSortMenu sort={sort} change={s => {setSort(s); try {localStorage.setItem(sortKey,s)} catch { /* Session selection still applies. */ }}}/>
  </div><div className="catalog-filter-row">
    <CatalogCategoryMenu category={f.category} change={category => change({ ...f, category })} />
    <CatalogGenresMenu genres={genres} value={f} change={value => change({ ...f, ...value })} />
    {single('availability', 'Наличие на диске', [
      ['', 'Любое наличие'],
      ['available', availabilityLabels.available, 'film', 'disk-available'],
      ['downloading', availabilityLabels.downloading, 'film', 'disk-downloading'],
      ['missing', availabilityLabels.missing, 'film', 'disk-missing'],
    ])}
    {single('watch', 'Статус просмотра', [
      ['', 'Любой статус'], ['yes', watchLabels.yes, 'eye'], ['no', watchLabels.no, 'bookmark', 'watch-wanted'],
    ])}
    <CatalogMenu label="Оценки" active={!!ratings} value={ratings}>{() => <>
      <section><strong>Моя оценка</strong>
        {[...choices, null].map(value => <label key={value ?? 'unrated'}>
          <input type="checkbox" checked={f.rating.includes(value)} onChange={event => change({ ...f,
            rating: event.target.checked ? [...f.rating, value] : f.rating.filter(item => item !== value),
          })} />
          {value === null ? 'Без оценки' : <><span aria-hidden="true">{'★'.repeat(value)}{'☆'.repeat(5 - value)}</span>{value}</>}
        </label>)}
        <button onClick={() => change({ ...f, rating: [] })}>Сбросить мою оценку</button>
      </section>
      <section><strong>Рейтинг TMDB</strong>
        <div className="catalog-rating-bounds">
          {(['min', 'max'] as const).map(bound => <label key={bound}>{bound === 'min' ? 'От' : 'До'}
            <input ref={bound === 'min' ? minInput : maxInput} type="number" inputMode="decimal" min="0" max="10" step="0.5"
              defaultValue={f.tmdb[bound] ?? ''} aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
              onInput={updateBounds}/>
          </label>)}
        </div>
        {error && <small role="alert" id={errorId}>{error}</small>}
        <label><input type="checkbox" checked={includeUnrated} onChange={event => change({ ...f,
          tmdb: { ...f.tmdb, includeUnrated: event.target.checked },
        })}/>Без рейтинга</label>
        <button onClick={() => { resetBounds(); change({ ...f, tmdb: initialFilters.tmdb }) }}>Сбросить рейтинг TMDB</button>
      </section>
      <button onClick={() => { resetBounds(); change({ ...f, rating: [], tmdb: initialFilters.tmdb }) }}>Сбросить оценки</button>
    </>}</CatalogMenu>
  </div>{(f.category || f.genres.length>0 || f.allGenres || f.availability || f.watch || ratings || error) &&
    <button className="catalog-reset" onClick={() => { resetBounds(); change(initialFilters) }}>Сбросить фильтры</button>}</div>
}
