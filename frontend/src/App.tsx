
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import './App.css'
import { generateUUID } from './utils/generateUUID'
import {
  CatalogCategoryMenu, CatalogControls, CatalogGenresMenu, CatalogIcon, CatalogMenu, CatalogSortMenu,
} from './components/CatalogControls'
import {
  availabilityDescriptions, availabilityLabels, catalogAvailability, collectGenreOptions,
  compareCatalogNames, compareMovies, initialFilters, marksDescription,
  marksLabels, matchesCatalog, matchesFilterSearch, normalizeFilterSearch, savedSort, watchLabels, type CatalogSort,
} from './data/catalogFilters'
import { ExternalAPIDialog, TelegramDialog } from './components/ConnectionSettings'
import { MovieDetailCard } from './components/MovieDetailCard'
import type { DownloadFeedback } from './components/DownloadReviewActions'
import { MoviePreview } from './components/MoviePreview'
import { PersonFilmography } from './components/PersonFilmography'
import { RecommendationResults } from './components/RecommendationResults'
import {
  DownloadDeliveryError,
  hasBlockingDownloadRequest,
  loadDownloadRequests,
  loadTasteTags,
  loadMovies,
  loadTmdbGenres,
  requestMoviesByTmdb,
  reviewDownload,
  saveUserData,
  type MovieView,
  type DownloadReviewDecision,
  type DownloadReviewItem,
  type TasteTagDefinition,
  type TmdbGenreDictionary,
} from './data/movieApi'
import type {
  MovieCredit,
  MovieUserDataUpdate,
  AvailabilityStatus,
} from './data/movieCatalog'
import {
  loadFilmographyWork,
  loadPerson,
  type PersonFilmographyItem,
  type PersonRecord,
} from './data/personApi'
import {
  cancelRecommendationJob,
  loadRecommendationJob,
  loadRecommendationConstraintOptions,
  loadRecommendationConstraintTags,
  loadRecommendationProfileAvailability,
  RecommendationApiError,
  startRecommendationJob,
  type RecommendationConstraintOptions,
  type RecommendationConstraints,
  type RecommendationTagDictionary,
  type RecommendationJobLog,
  type RecommendationProfileAvailability,
  type RecommendationProfileOptions,
  type RecommendationPresetSnapshot,
  type ConfiguratorRecommendationRequest,
  type ConfiguratorRecommendationRequestV3,
  type ConfiguratorPresetSettings,
  type MoodSelections,
  type SessionMoodScale,
  type RecommendationExperience,
  type RecommendationResponse,
  type ReferenceMovie,
} from './data/recommendationApi'
import {
  cancelLibraryImport,
  loadLibraryImport,
  startCandidateLibraryImport,
  startLibraryImport,
  type LibraryImportItem,
  type LibraryImportLog,
  type MediaSyncStatus,
} from './data/librarianApi'
import MediaSyncDialog from './components/MediaSyncDialog'
import { RecommendationTagPicker } from './components/RecommendationTagPicker'
import { RecommendationPresets, type PresetOption } from './components/RecommendationPresets'
import {
  CineLibraryWordmark,
  getTypographyVariant,
} from './components/TypographyPreview'

const personDepartmentNames: Record<string, string> = {
  Acting: 'Актёрское мастерство', Directing: 'Режиссура', Production: 'Продюсирование',
  Writing: 'Сценарии', Camera: 'Операторская работа', Sound: 'Звук',
}

function formatPersonDate(value: string) {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('ru-RU', {
    dateStyle: 'long',
    timeZone: 'UTC',
  })
}

function formatPersonBirth(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const birthday = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(birthday.getTime()) || birthday.toISOString().slice(0, 10) !== value) return value
  const today = new Date()
  const beforeBirthday = today.getMonth() < birthday.getUTCMonth() || (
    today.getMonth() === birthday.getUTCMonth() && today.getDate() < birthday.getUTCDate()
  )
  const age = today.getFullYear() - birthday.getUTCFullYear() - Number(beforeBirthday)
  const unit = new Intl.PluralRules('ru').select(age)
  return age < 0 ? formatPersonDate(value) : `${formatPersonDate(value)} · ${age} ${unit === 'one' ? 'год' : unit === 'few' ? 'года' : 'лет'}`
}

interface FilmographyPreview {
  work: PersonFilmographyItem
  anchor: HTMLElement
  manual: boolean
  documentary: boolean
}

interface ReferenceSelection extends ReferenceMovie {
  movie: MovieView
  note: string
}

function referenceKey({ mediaType, tmdbId }: Pick<ReferenceMovie, 'mediaType' | 'tmdbId'>) {
  return `${mediaType}:${tmdbId}`
}

const referencePageSize = 24
const genreStates = [
  { id: 'ignore', label: 'Не учитывать' },
  { id: 'prefer', label: '+ Предпочитать' },
  { id: 'exclude', label: '− Исключить' },
  { id: 'require', label: 'Обязательно' },
] as const
type GenreState = typeof genreStates[number]['id']
const genreCycle = { ignore: 'prefer', prefer: 'exclude', exclude: 'ignore', require: 'ignore' } as const

const categoryNames = { movie: 'Художественные фильмы', tv: 'Сериалы', doc: 'Документальное кино' }
type RecommendationCategory = keyof typeof categoryNames
type PreferencePickerKind = 'references' | 'categories' | 'genres' | 'subgenres'

function PreferencePicker({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const dialog = ref.current!
    const opener = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={ref} className="configurator-picker" aria-labelledby={titleId}
    onClick={event => event.stopPropagation()} onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Escape' && !event.currentTarget.querySelector(':popover-open')) {
        event.preventDefault()
        close()
      }
    }}
    onCancel={event => { event.preventDefault(); close() }}>
    <header>
      <h3 id={titleId}>{title}</h3>
      <button type="button" className="configurator-secondary" aria-label="Закрыть список" onClick={close}>×</button>
    </header>
    <div className="configurator-picker-content">{children}</div>
    <footer><button type="button" className="configurator-primary" onClick={close}>Готово</button></footer>
  </dialog>
}
const regionNames = new Intl.DisplayNames('ru', { type: 'region', fallback: 'none' })
const languageNames = new Intl.DisplayNames('ru', { type: 'language', fallback: 'none' })
const initialConstraints: Omit<RecommendationConstraints, 'yearFrom' | 'yearTo'> & {
  yearFrom: string
  yearTo: string
} = {
  tagIds: [], note: '',
  category: null, yearFrom: '', yearTo: '', country: null, originalLanguage: null,
  ageRating: null, minTmdbRating: null, allowPreviouslyWatched: false,
}

function constraintSnapshot(draft: typeof initialConstraints): RecommendationConstraints {
  return {
    ...initialConstraints,
    ...draft,
    note: draft.note.trim(),
    yearFrom: draft.yearFrom ? Number(draft.yearFrom) : null,
    yearTo: draft.yearTo ? Number(draft.yearTo) : null,
  }
}

function constraintChoices(options: RecommendationConstraintOptions) {
  const sortByName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name, 'ru')
  const countryCode = /^[A-Z]{2}$/
  const languageCode = /^[a-z]{2}$/
  return {
    countries: Object.entries(options.countries)
      .filter(([id]) => countryCode.test(id))
      .map(([id, name]) => ({ id, name: regionNames.of(id) ?? name ?? id }))
      .sort(sortByName),
    languages: Object.entries(options.languages)
      .filter(([id]) => languageCode.test(id))
      .map(([id, name]) => ({ id, name: languageNames.of(id) ?? name ?? id }))
      .sort(sortByName),
    ageRatings: Object.entries(options.certifications)
      .filter(([country]) => countryCode.test(country))
      .flatMap(([country, ratings]) => ratings.map(rating => ({
        id: `${country}:${rating}`,
        name: `${regionNames.of(country) ?? options.countries[country] ?? country} · ${rating}`,
        country, rating,
      })))
      .sort(sortByName),
  }
}

function ConstraintMenu({ label, value, options, change }: {
  label: string
  value: string | null
  options: { id: string; name: string }[]
  change: (value: string | null) => void
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase('ru')
  const visible = options.filter(({ id, name }) => `${name} ${id}`.toLocaleLowerCase('ru').includes(query))
  return (
    <CatalogMenu label={label} active={value !== null} value={options.find(item => item.id === value)?.name}>
      {close => <>
        <input type="search" className="configurator-option-search" aria-label={`Поиск: ${label}`}
          placeholder="Поиск" value={search} onChange={event => setSearch(event.target.value)} />
        <button type="button" aria-pressed={value === null} onClick={() => {
          change(null)
          setSearch('')
          close()
        }}>Без ограничения</button>
        {visible.map(item => (
          <button type="button" key={item.id} aria-pressed={value === item.id} onClick={() => {
            change(item.id)
            setSearch('')
            close()
          }}>{item.name}</button>
        ))}
        {!visible.length && <small>Совпадений нет</small>}
      </>}
    </CatalogMenu>
  )
}

function ReferenceMovieInfo({ movie }: { movie: MovieView }) {
  return <>
    {movie.poster ? <img src={movie.poster} alt="" loading="lazy" />
      : <span className="configurator-poster-fallback">Нет постера</span>}
    <div className="configurator-reference-info">
      <strong>{movie.title}</strong>
      <small>
        {[movie.year, movie.mediaType === 'tv' ? 'Сериал' : null,
          movie.personalRating === null ? null : `Моя оценка: ${movie.personalRating}/5`]
          .filter(Boolean).join(' · ')}
      </small>
    </div>
  </>
}

const configuratorCards = [
  { id: 'wish', title: 'Пожелание', question: 'Что хотите посмотреть?' },
  {
    id: 'references',
    title: 'Ориентиры',
    question: 'На какие фильмы ориентироваться?',
  },
  { id: 'genres', title: 'Жанры', question: 'Какие жанры учитывать?' },
  {
    id: 'constraints',
    title: 'Ограничения',
    question: 'Есть ли дополнительные ограничения?',
  },
]

const configuratorProfiles = [
  {
    option: 'usePersonalPreferences',
    availability: 'personalPreferences',
    label: 'Учитывать мои кинематографические предпочтения',
    summaryLabel: 'Личные предпочтения',
    unavailable: 'В просмотренном пока нет личных оценок, тегов или отзывов.',
  },
  {
    option: 'useLibraryDnaProfile',
    availability: 'libraryDnaProfile',
    label: 'Учитывать DNA-профиль библиотеки',
    summaryLabel: 'DNA-профиль библиотеки',
    unavailable: 'В просмотренном пока нет доступных Movie DNA.',
  },
] as const

const recommendationExperiences: Record<RecommendationExperience, string> = {
  relax: 'Расслабиться', cheer_up: 'Поднять настроение', comfort: 'Ощутить уют',
  escape: 'Отвлечься от реальности', immerse: 'Погрузиться в другой мир',
  adventure: 'Пережить приключение', surprise: 'Удивиться', tension: 'Испытать напряжение',
  think: 'Поразмышлять', inspire: 'Вдохновиться', move: 'Тронуться до слёз',
  aesthetic: 'Получить эстетическое удовольствие',
}
const moodTagGroups = new Set(['mood', 'emotion', 'humor', 'ending'])
const isMoodTag = (id: string) => moodTagGroups.has(id.split('.')[0])
const moodScales = [
  { key: 'emotionalLoad', label: 'Эмоциональная нагрузка', min: 'Лёгкая', max: 'Интенсивная' },
  { key: 'intellectualLoad', label: 'Интеллектуальная нагрузка', min: 'Отдых', max: 'Сложное осмысление' },
  { key: 'humorAmount', label: 'Количество юмора', min: 'Без юмора', max: 'Много юмора' },
  { key: 'optimism', label: 'Оптимизм', min: 'Пессимизм', max: 'Жизнеутверждающий тон' },
] as const
const moodGroups: { key: keyof MoodSelections; label: string; options: string[] }[] = [
  { key: 'impressions', label: 'Желаемые впечатления', options: ['Расслабиться', 'Отвлечься', 'Посмеяться', 'Вдохновиться', 'Растрогаться', 'Удивиться', 'Поразмышлять', 'Ощутить восхищение', 'Испытать волнение', 'Эстетическое удовольствие'] },
  { key: 'atmosphere', label: 'Атмосфера', options: ['Тёплая', 'Уютная', 'Светлая', 'Романтическая', 'Мечтательная', 'Сказочная', 'Ностальгическая', 'Меланхоличная', 'Загадочная', 'Мрачная'] },
  { key: 'humor', label: 'Характер юмора', options: ['Добрый', 'Тонкий', 'Интеллектуальный', 'Ироничный', 'Сатирический', 'Абсурдный', 'Саркастический', 'Чёрный', 'Невозмутимый', 'Эксцентричный'] },
  { key: 'aftertaste', label: 'Эмоциональное послевкусие', options: ['Радость', 'Душевное тепло', 'Надежда', 'Вдохновение', 'Умиротворение', 'Восхищение', 'Светлая грусть', 'Катарсис', 'Приятное удивление', 'Повод для размышлений'] },
  { key: 'unwanted', label: 'Нежелательные переживания', options: ['Безысходность', 'Подавленность', 'Страх', 'Тревога', 'Отвращение', 'Эмоциональное истощение', 'Чувство несправедливости', 'Раздражение', 'Ощущение одиночества', 'Тягостное послевкусие'] },
]
const sessionMoodScale = { 1: 0, 2: 3, 3: 5, 4: 8, 5: 10 } as const
const emptyMood: ConfiguratorRecommendationRequestV3['emotional'] = {
  wish: '', experiences: [], tagIds: [], emotionalLoad: null, intellectualLoad: null,
  aftertaste: '', avoid: '', humorAmount: null, optimism: null,
  selections: { impressions: [], atmosphere: [], humor: [], aftertaste: [], unwanted: [] },
}

function presetMood(preset: Extract<ConfiguratorPresetSettings, { kind: 'emotional' }>) {
  if ('scaleVersion' in preset) return { ...emptyMood, ...preset.settings }
  const { emotionalLoad, intellectualLoad, ...settings } = preset.settings
  return {
    ...emptyMood, ...settings,
    emotionalLoad: emotionalLoad === null ? null : sessionMoodScale[emotionalLoad],
    intellectualLoad: intellectualLoad === null ? null : sessionMoodScale[intellectualLoad],
  }
}

function builtinMoodPreset(id: string, name: string, selections: Partial<MoodSelections>,
  [emotionalLoad, intellectualLoad, humorAmount, optimism]: [SessionMoodScale, SessionMoodScale, SessionMoodScale, SessionMoodScale],
): PresetOption {
  return { id, name, origin: 'builtin', version: 1, preset: { kind: 'emotional', scaleVersion: 3, settings: {
    ...emptyMood, selections: { ...emptyMood.selections, ...selections },
    emotionalLoad, intellectualLoad, humorAmount, optimism,
  } } }
}

const builtinMoodPresets = [
  builtinMoodPreset('mood-kind-smart', 'Умное и доброе кино', {
    impressions: ['Расслабиться', 'Поразмышлять'], atmosphere: ['Тёплая', 'Светлая'],
    humor: ['Тонкий', 'Интеллектуальный'], aftertaste: ['Душевное тепло', 'Надежда'],
    unwanted: ['Безысходность', 'Тягостное послевкусие'],
  }, [3, 8, 6, 9]),
  builtinMoodPreset('mood-cozy-evening', 'Уютный вечер', {
    impressions: ['Расслабиться'], atmosphere: ['Тёплая', 'Уютная'], humor: ['Добрый'], aftertaste: ['Умиротворение'],
  }, [2, 3, 5, 8]),
  builtinMoodPreset('mood-laughter', 'Хочу посмеяться', {
    impressions: ['Посмеяться'], humor: ['Добрый', 'Ироничный'], aftertaste: ['Радость'],
  }, [2, 4, 10, 8]),
  builtinMoodPreset('mood-philosophical-evening', 'Философский вечер', {
    impressions: ['Поразмышлять'], atmosphere: ['Меланхоличная'], aftertaste: ['Катарсис'],
  }, [6, 10, 2, 5]),
]

const emptyPreferences: ConfiguratorRecommendationRequest['technical'] = {
  usePersonalPreferences: false, useLibraryDnaProfile: false,
  constraints: constraintSnapshot(initialConstraints), references: [],
  genres: { required: [], preferred: [], excluded: [] }, acknowledgedUnverifiedTags: [],
  searchScope: 'all', availability: null,
  categories: [], subgenres: [],
}

function presetPreferences(settings: ConfiguratorRecommendationRequest['technical']) {
  const { category } = settings.constraints
  return {
    ...emptyPreferences, ...settings,
    constraints: { ...emptyPreferences.constraints, ...settings.constraints, category: null },
    references: settings.references.map(({ mediaType, tmdbId, relation, note }) => ({
      mediaType, tmdbId, relation, note: note?.trim() || undefined,
    })),
    genres: {
      required: [...settings.genres.required].sort((a, b) => a - b),
      preferred: [...settings.genres.preferred].sort((a, b) => a - b),
      excluded: [...settings.genres.excluded].sort((a, b) => a - b),
    },
    searchScope: settings.searchScope ?? 'all',
    availability: settings.availability ?? null,
    categories: settings.categories ?? (category ? [category] : []),
    subgenres: settings.subgenres ?? [],
  }
}

function projectLegacyPreset(
  source: RecommendationPresetSnapshot, kind: ConfiguratorPresetSettings['kind'],
): PresetOption {
  const { id, name, constraints } = source
  return {
    id, name, origin: 'builtin', version: 1,
    preset: kind === 'emotional'
      ? { kind, scaleVersion: 3, settings: { ...emptyMood, tagIds: constraints.tagIds.filter(isMoodTag) } }
      : { kind, settings: { ...emptyPreferences, constraints: {
        ...constraints, tagIds: constraints.tagIds.filter(tag => !isMoodTag(tag)),
      } } },
  }
}

function CineLibraryHero() {
  return (
    <div className="cinelibrary-hero">
      <CineLibraryWordmark variant={getTypographyVariant(16)} />
      <p className="cinelibrary-tagline">Ваша личная история кино</p>
    </div>
  )
}

const EMPTY_CATALOG: MovieView[] = []

function App() {
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [connectionDialog, setConnectionDialog] = useState<'telegram' | 'api' | null>(null)
  const menuToggle = useRef<HTMLButtonElement>(null)
  const settingsSidebar = useRef<HTMLElement>(null)
  useEffect(() => {
    if (isMenuOpen) settingsSidebar.current?.querySelector('button')?.focus()
  }, [isMenuOpen])

  const [knownMovies, setKnownMovies] = useState<MovieView[]>([])
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [loadedCatalogRevision, setLoadedCatalogRevision] = useState<number | null>(null)
  const [mediaCatalog, setMediaCatalog] = useState<{
    status: MediaSyncStatus
    revision: number
    movies: MovieView[] | null
  } | null>(null)
  const [changingWatchId, setChangingWatchId] = useState<number | null>(null)
  const [watchNotice, setWatchNotice] = useState<MovieView | null>(null)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState(() => ({ ...initialFilters, availability: 'available' }))
  const [sort, setSort] = useState<CatalogSort>(savedSort)
  const mediaStatus = filters.availability === 'available' || filters.availability === 'downloading'
    ? filters.availability : null
  const currentMedia = mediaCatalog?.status === mediaStatus && mediaCatalog.revision === catalogRevision
    ? mediaCatalog : null
  const catalogMovies = mediaStatus ? currentMedia?.movies ?? EMPTY_CATALOG : knownMovies
  const knownGenres = useMemo(() => collectGenreOptions(catalogMovies.flatMap(movie => movie.genreDetails)), [catalogMovies])
  const [appliedCatalogGenres, setAppliedCatalogGenres] = useState(knownGenres)
  const catalogReady = mediaStatus ? currentMedia?.movies != null : loadedCatalogRevision === catalogRevision
  if (catalogReady && appliedCatalogGenres !== knownGenres) {
    setAppliedCatalogGenres(knownGenres)
    const genres = knownGenres.reconcileSelection(filters.genres)
    if (genres !== filters.genres) setFilters({ ...filters, genres })
  }
  const movies = useMemo(() => catalogMovies
    .filter(movie => matchesCatalog(movie, filters, search, knownGenres.keyFor))
    .sort((a, b) => compareMovies(a, b, sort)), [catalogMovies, filters, search, sort, knownGenres])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const catalogLoading = mediaStatus ? currentMedia === null : isLoading
  const catalogError = currentMedia?.movies === null ? 'Не удалось загрузить медиатеку.' : error
  const [selectedMovie, setSelectedMovie] = useState<MovieView | null>(null)
  const [selectedPerson, setSelectedPerson] = useState<MovieCredit | null>(null)
  const [personDetails, setPersonDetails] = useState<PersonRecord | null>(null)
  const [isPersonLoading, setIsPersonLoading] = useState(false)
  const [personError, setPersonError] = useState('')
  const [personLoadAttempt, setPersonLoadAttempt] = useState(0)
  const [biographyExpanded, setBiographyExpanded] = useState(false)
  const longBiography = (personDetails?.biography.length ?? 0) > 300
    || (personDetails?.biography.split('\n').length ?? 0) > 4
  const [tasteTags, setTasteTags] = useState<TasteTagDefinition[]>([])
  const [isMovieEditing, setIsMovieEditing] = useState(false)
  const [draftPersonalRating, setDraftPersonalRating] = useState<number | null>(null)
  const [draftTagCodes, setDraftTagCodes] = useState<string[]>([])
  const [draftComment, setDraftComment] = useState('')
  const [filmographyPreview, setFilmographyPreview] =
    useState<FilmographyPreview | null>(null)
  const [filmographyDetail, setFilmographyDetail] = useState<{
    work: PersonFilmographyItem
    detailsUnavailable: boolean
  } | null>(null)
  const personDialogRef = useRef<HTMLDivElement>(null)
  const filmographyCloseButtonRef = useRef<HTMLButtonElement>(null)
  const filmographyReturnRef = useRef<{ row: HTMLButtonElement; scrollTop: number } | null>(null)
  const personCloseButtonRef = useRef<HTMLButtonElement>(null)
  const personOpenerRef = useRef<{ trigger: HTMLElement; dialog: HTMLElement | null; scrollTop: number } | null>(null)
  const [requestingMovieId, setRequestingMovieId] = useState<number | null>(null)
  const requestInFlight = useRef(false)
  const [downloadResults, setDownloadResults] = useState<Partial<Record<number, DownloadFeedback>>>({})
  const [activeDownloadIds, setActiveDownloadIds] = useState<ReadonlySet<number>>(() => new Set())
  const [enlargedImage, setEnlargedImage] = useState<{
    src: string
    alt: string
  } | null>(null)
  const [isRecommendationOpen, setIsRecommendationOpen] = useState(false)
  const [isLibraryImportOpen, setIsLibraryImportOpen] = useState(false)
  const [libraryImportText, setLibraryImportText] = useState('')
  const [libraryImportJobId, setLibraryImportJobId] = useState<string | null>(null)
  const [libraryImportLogs, setLibraryImportLogs] = useState<LibraryImportLog[]>([])
  const [libraryImportItems, setLibraryImportItems] = useState<LibraryImportItem[]>([])
  const [selectedImportCandidateIds, setSelectedImportCandidateIds] = useState<Set<number>>(
    new Set(),
  )
  const [activeCandidateImportIds, setActiveCandidateImportIds] = useState<Set<number>>(
    new Set(),
  )
  const [libraryImportError, setLibraryImportError] = useState('')
  const [isLibraryImportRunning, setIsLibraryImportRunning] = useState(false)
  const [isStoppingLibraryImport, setIsStoppingLibraryImport] = useState(false)
  const libraryHeading = useRef<HTMLHeadingElement>(null)
  const [configuratorStep, setConfiguratorStep] = useState(0)
  const [mood, setMood] = useState(emptyMood)
  const configuratorWish = mood.wish
  const [profileAvailability, setProfileAvailability] =
    useState<RecommendationProfileAvailability | null>(null)
  const [profileAvailabilityFailed, setProfileAvailabilityFailed] = useState(false)
  const [profileChoices, setProfileChoices] = useState<Partial<RecommendationProfileOptions>>({})
  const profilesLoading = profileAvailability === null && !profileAvailabilityFailed
  const profileOptions: RecommendationProfileOptions = {
    usePersonalPreferences: Boolean(profileAvailability?.personalPreferences)
      && (profileChoices.usePersonalPreferences ?? emptyPreferences.usePersonalPreferences),
    useLibraryDnaProfile: Boolean(profileAvailability?.libraryDnaProfile)
      && (profileChoices.useLibraryDnaProfile ?? emptyPreferences.useLibraryDnaProfile),
  }
  const profileStatus = (profile: typeof configuratorProfiles[number]) => {
    if (profilesLoading) return 'проверяем доступность'
    if (profileAvailabilityFailed) return 'доступность не проверена'
    if (!profileAvailability?.[profile.availability]) return 'данных пока нет'
    return profileOptions[profile.option] ? 'учитывается' : 'выключено'
  }
  const [referenceSelections, setReferenceSelections] = useState<ReferenceSelection[]>([])
  const [genreSelections, setGenreSelections] = useState<Partial<Record<number, GenreState>>>({})
  const [preferencePicker, setPreferencePicker] = useState<PreferencePickerKind | null>(null)
  const [categorySelections, setCategorySelections] = useState<RecommendationCategory[]>([])
  const [subgenres, setSubgenres] = useState<string[]>([])
  const [pickerSearch, setPickerSearch] = useState('')
  const [genrePickerType, setGenrePickerType] = useState<'' | 'movie' | 'tv'>('')
  const [genreDictionary, setGenreDictionary] = useState<TmdbGenreDictionary | null>(null)
  const [genreLoadError, setGenreLoadError] = useState('')
  const [genreLoadAttempt, setGenreLoadAttempt] = useState(0)
  const [configuratorSearch, setConfiguratorSearch] = useState('')
  const [referenceFilters, setReferenceFilters] = useState(initialFilters)
  const [referenceSort, setReferenceSort] = useState<CatalogSort>('rating_desc')
  const [referenceVisibleCount, setReferenceVisibleCount] = useState(referencePageSize)
  const [configuratorConstraints, setConfiguratorConstraints] = useState(initialConstraints)
  const [searchScope, setSearchScope] = useState<'all' | 'library'>('all')
  const [recommendationAvailability, setRecommendationAvailability] =
    useState<'on_disk' | 'off_disk' | null>(null)
  const [appliedPreset, setAppliedPreset] = useState<PresetOption | null>(null)
  const [appliedMoodPreset, setAppliedMoodPreset] = useState<PresetOption | null>(null)
  const [constraintTags, setConstraintTags] = useState<RecommendationTagDictionary | null>(null)
  const [constraintTagError, setConstraintTagError] = useState('')
  const [constraintTagAttempt, setConstraintTagAttempt] = useState(0)
  const [constraintOptions, setConstraintOptions] = useState<RecommendationConstraintOptions | null>(null)
  const constraintPickers = useMemo(() => constraintOptions ? constraintChoices(constraintOptions) : null, [constraintOptions])
  const [constraintLoadError, setConstraintLoadError] = useState('')
  const [constraintLoadAttempt, setConstraintLoadAttempt] = useState(0)
  const [isConfiguratorSummary, setIsConfiguratorSummary] = useState(false)
  const recommendationOpener = useRef<HTMLButtonElement>(null)
  const recommendationHeading = useRef<HTMLHeadingElement>(null)
  const configuratorHeading = useRef<HTMLHeadingElement>(null)
  const configuratorContent = useRef<HTMLDivElement>(null)
  const configuratorTabScroll = useRef([0, 0])
  const [recommendationCount, setRecommendationCount] = useState(5)
  const [submittedRecommendation, setSubmittedRecommendation] = useState<ConfiguratorRecommendationRequestV3 | null>(null)
  const recommendationSubmitting = useRef(false)
  const recommendationAttempt = useRef<{ key: string; snapshot: string } | null>(null)
  const [recommendationResult, setRecommendationResult] =
    useState<RecommendationResponse | null>(null)
  const [isRecommending, setIsRecommending] = useState(false)
  const [recommendationJobId, setRecommendationJobId] = useState<string | null>(null)
  const [recommendationLogs, setRecommendationLogs] =
    useState<RecommendationJobLog[]>([])
  const [isStoppingRecommendation, setIsStoppingRecommendation] = useState(false)
  const [recommendationError, setRecommendationError] = useState('')
  const closeRecommendation = useCallback(() => {
    setIsRecommendationOpen(false)
    recommendationOpener.current?.focus({ preventScroll: true })
  }, [])
  const movieCloseButtonRef = useRef<HTMLButtonElement>(null)
  const movieTriggerRef = useRef<HTMLElement | null>(null)
  const previewTimerRef = useRef<number | null>(null)
  const previewOpenerRef = useRef<HTMLButtonElement | null>(null)
  const selectedMovieId = selectedMovie?.id
  const selectedMovieTmdbId = selectedMovie?.tmdbId ?? null

  const showMediaStatus = (availability: MediaSyncStatus | '') => {
    setWatchNotice(null)
    setSearch('')
    setFilters({ ...initialFilters, availability })
    setIsMenuOpen(false)
    requestAnimationFrame(() => libraryHeading.current?.focus())
  }

  const closeMovie = () => {
    setSelectedPerson(null)
    setSelectedMovie(null)
    setIsMovieEditing(false)
    setDraftPersonalRating(null)
    setDraftTagCodes([])
    setDraftComment('')
  }

  const openMovie = (movie: MovieView) => {
    movieTriggerRef.current = document.activeElement as HTMLElement | null
    setIsMovieEditing(false)
    setSelectedMovie(movie)
  }

  const closePerson = () => {
    closeFilmographyPreview(false)
    setSelectedPerson(null)
    setPersonDetails(null)
    setIsPersonLoading(false)
    setPersonError('')
  }

  const openPerson = (person: MovieCredit) => {
    const trigger = document.activeElement
    if (trigger instanceof HTMLElement) {
      const dialog = trigger.closest<HTMLElement>('[role="dialog"]')
      personOpenerRef.current = { trigger, dialog, scrollTop: dialog?.scrollTop ?? 0 }
    }
    setBiographyExpanded(false)
    closeFilmographyPreview(false)
    setPersonDetails(null)
    setIsPersonLoading(person.personId !== null)
    setPersonError(
      person.personId === null
        ? 'Карточка пока не связана с базой людей.'
        : '',
    )
    setSelectedPerson(person)
  }

  const retryPerson = () => {
    setPersonError('')
    setIsPersonLoading(true)
    setPersonLoadAttempt(attempt => attempt + 1)
  }

  const openFilmographyDetail = (row: HTMLButtonElement, work: PersonFilmographyItem) => {
    closeFilmographyPreview(false)
    filmographyReturnRef.current = {
      row,
      scrollTop: personDialogRef.current?.scrollTop ?? 0,
    }
    setFilmographyDetail({ work, detailsUnavailable: false })
  }

  const clearPreviewTimer = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current)
      previewTimerRef.current = null
    }
  }, [])

  const closeFilmographyPreview = useCallback((restoreFocus: boolean) => {
    clearPreviewTimer()
    setFilmographyPreview(null)
    if (restoreFocus) previewOpenerRef.current?.focus({ preventScroll: true })
    previewOpenerRef.current = null
  }, [clearPreviewTimer])

  useEffect(() => clearPreviewTimer, [clearPreviewTimer])

  const hoverFilmographyItem = (anchor: HTMLElement, work: PersonFilmographyItem) => {
    if (filmographyPreview?.manual) return
    clearPreviewTimer()
    if (filmographyPreview?.anchor === anchor) return
    previewTimerRef.current = window.setTimeout(() => {
      if (anchor.isConnected) setFilmographyPreview({ anchor, work, manual: false, documentary: work.documentary })
    }, 550)
  }

  const scheduleFilmographyPreviewClose = () => {
    if (filmographyPreview?.manual) return
    clearPreviewTimer()
    previewTimerRef.current = window.setTimeout(() => closeFilmographyPreview(false), 250)
  }

  const openFilmographyPreview = (
    anchor: HTMLElement,
    opener: HTMLButtonElement,
    work: PersonFilmographyItem,
  ) => {
    clearPreviewTimer()
    if (filmographyPreview?.manual && filmographyPreview.anchor === anchor) {
      closeFilmographyPreview(true)
      return
    }
    previewOpenerRef.current = opener
    setFilmographyPreview({ anchor, work, manual: true, documentary: work.documentary })
  }

  const previewWorkId = filmographyPreview?.work.tmdbMovieId
  const previewMediaType = filmographyPreview?.work.mediaType
  const previewNeedsDetails = filmographyPreview !== null && (
    !filmographyPreview.work.overview || filmographyPreview.work.genres.length === 0
  )

  const filmographyDetailOpen = filmographyDetail !== null
  const personOpen = selectedPerson !== null
  const detailMediaType = filmographyDetail?.work.mediaType
  const detailWorkId = filmographyDetail?.work.tmdbMovieId
  const detailNeedsData = filmographyDetail !== null && (
    !filmographyDetail.work.overview || filmographyDetail.work.genres.length === 0
  )

  useLayoutEffect(() => {
    if (personOpen) {
      personCloseButtonRef.current?.focus()
      return
    }
    const opener = personOpenerRef.current
    if (opener) {
      if (opener.dialog) opener.dialog.scrollTop = opener.scrollTop
      opener.trigger.focus({ preventScroll: true })
      personOpenerRef.current = null
    }
  }, [personOpen])

  useLayoutEffect(() => {
    if (filmographyDetailOpen) {
      filmographyCloseButtonRef.current?.focus()
      return
    }
    const previous = filmographyReturnRef.current
    if (previous && personDialogRef.current) {
      personDialogRef.current.scrollTop = previous.scrollTop
      previous.row.focus({ preventScroll: true })
    }
    filmographyReturnRef.current = null
  }, [filmographyDetailOpen])

  useEffect(() => {
    if (!detailMediaType || detailWorkId === undefined || !detailNeedsData) return
    const controller = new AbortController()
    loadFilmographyWork(detailMediaType, detailWorkId, controller.signal)
      .then((work) => {
        if (controller.signal.aborted) return
        setFilmographyDetail((current) => {
          if (current?.work.tmdbMovieId !== work.tmdbMovieId || current.work.mediaType !== work.mediaType) {
            return current
          }
          const row = current.work
          return {
            work: {
              ...row,
              overview: row.overview || work.overview,
              genres: row.genres.length > 0 ? row.genres : work.genres,
              posterUrl: row.posterUrl ?? work.posterUrl,
              voteAverage: row.voteAverage ?? work.voteAverage,
              releaseYear: row.releaseYear ?? work.releaseYear,
            },
            detailsUnavailable: false,
          }
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFilmographyDetail((current) => current && { ...current, detailsUnavailable: true })
        }
      })
    return () => controller.abort()
  }, [detailMediaType, detailNeedsData, detailWorkId])

  useEffect(() => {
    if (previewWorkId === undefined || !previewMediaType || !previewNeedsDetails) return
    const controller = new AbortController()
    loadFilmographyWork(previewMediaType, previewWorkId, controller.signal)
      .then((work) => {
        if (controller.signal.aborted) return
        setFilmographyPreview((preview) => {
          if (preview?.work.tmdbMovieId !== work.tmdbMovieId || preview.work.mediaType !== work.mediaType) return preview
          const row = preview.work
          return {
            ...preview,
            work: {
              ...row,
              genres: row.genres.length ? row.genres : work.genres,
              overview: row.overview || work.overview,
              posterUrl: row.posterUrl ?? work.posterUrl,
              voteAverage: row.voteAverage ?? work.voteAverage,
              releaseYear: row.releaseYear ?? work.releaseYear,
            },
          }
        })
      })
      .catch(() => {
        // Keep the information already provided by the list.
      })
    return () => controller.abort()
  }, [previewMediaType, previewNeedsDetails, previewWorkId])

  useEffect(() => {
    const controller = new AbortController()
    setIsLoading(true)
    setError('')
    loadMovies('', 'all', { genre: '', sort: 'title_asc' }, controller.signal)
      .then(items => {
        if (controller.signal.aborted) return
        setKnownMovies(items)
        setLoadedCatalogRevision(catalogRevision)
      })
      .catch(() => { if (!controller.signal.aborted) setError('Не удалось загрузить библиотеку.') })
      .finally(() => { if (!controller.signal.aborted) setIsLoading(false) })
    return () => controller.abort()
  }, [catalogRevision])

  useEffect(() => {
    const controller = new AbortController()
    loadDownloadRequests(controller.signal)
      .then((requests) => {
        if (!controller.signal.aborted) {
          const active = requests.filter((request) => request.status === 'requested')
          setActiveDownloadIds((current) => new Set([...current, ...active.map((request) => request.tmdbMovieId)]))
        }
      })
      .catch(() => {
        // The write endpoint also checks active requests when the list is unavailable.
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!mediaStatus) return
    const controller = new AbortController()
    const save = (movies: MovieView[] | null) => {
      if (!controller.signal.aborted) setMediaCatalog({ status: mediaStatus, revision: catalogRevision, movies })
    }
    loadMovies('', 'all', { genre: '', sort: 'title_asc', availability: mediaStatus, personalLibrary: false }, controller.signal)
      .then(save)
      .catch(() => save(null))
    return () => controller.abort()
  }, [mediaStatus, catalogRevision])

  useEffect(() => {
    const controller = new AbortController()
    loadTasteTags(controller.signal)
      .then(setTasteTags)
      .catch((requestError: unknown) => {
        if (requestError instanceof DOMException && requestError.name === 'AbortError') {
          return
        }
        setError('Не удалось загрузить теги впечатлений.')
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!isRecommendationOpen) return
    const controller = new AbortController()
    loadRecommendationProfileAvailability(controller.signal)
      .then((availability) => {
        if (!controller.signal.aborted) setProfileAvailability(availability)
      })
      .catch(() => {
        if (!controller.signal.aborted) setProfileAvailabilityFailed(true)
      })
    return () => controller.abort()
  }, [isRecommendationOpen])

  useLayoutEffect(() => {
    if (!isRecommendationOpen) return
    if (configuratorContent.current) {
      configuratorContent.current.scrollTop = isConfiguratorSummary ? 0 : configuratorTabScroll.current[Number(configuratorStep > 0)]
    }
    const heading = configuratorHeading.current ?? recommendationHeading.current
    heading?.focus({ preventScroll: true })
  }, [isRecommendationOpen, configuratorStep, isConfiguratorSummary, recommendationResult])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || configuratorStep === 0 || genreDictionary) return
    const controller = new AbortController()
    loadTmdbGenres(controller.signal)
      .then((dictionary) => {
        if (!controller.signal.aborted) {
          setGenreDictionary(dictionary)
          setGenreLoadError('')
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setGenreLoadError(error instanceof Error ? error.message : 'Не удалось загрузить справочник жанров TMDB')
        }
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, configuratorStep, genreDictionary, genreLoadAttempt])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || configuratorStep === 0 || constraintOptions) return
    const controller = new AbortController()
    loadRecommendationConstraintOptions(controller.signal)
      .then(options => {
        if (!controller.signal.aborted) {
          setConstraintOptions(options)
          setConstraintLoadError('')
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setConstraintLoadError(error instanceof Error ? error.message : 'Не удалось загрузить справочники TMDB')
        }
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, configuratorStep, constraintOptions, constraintLoadAttempt])

  useEffect(() => {
    if (!isRecommendationOpen || isConfiguratorSummary || constraintTags) return
    const controller = new AbortController()
    loadRecommendationConstraintTags(controller.signal)
      .then(dictionary => {
        if (!controller.signal.aborted) {
          setConstraintTags(dictionary)
          setConstraintTagError('')
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setConstraintTagError(error instanceof Error ? error.message : 'Не удалось загрузить теги ограничений')
        }
      })
    return () => controller.abort()
  }, [isRecommendationOpen, isConfiguratorSummary, configuratorStep, constraintTags, constraintTagAttempt])

  useEffect(() => {
    if (!recommendationJobId) return
    const controller = new AbortController()
    let timer: number | undefined

    const poll = async () => {
      try {
        const job = await loadRecommendationJob(recommendationJobId, controller.signal)
        if (controller.signal.aborted) return
        setRecommendationLogs(job.logs)
        setRecommendationError('')
        if (job.status === 'completed' && job.result) {
          setRecommendationResult(job.result)
        } else if (job.status === 'failed' || job.status === 'completed') {
          setRecommendationError(job.error || 'Подбор завершился без результата')
        } else if (job.status === 'cancelled') {
          setRecommendationError('Подбор остановлен пользователем.')
        } else {
          timer = window.setTimeout(() => void poll(), 1000)
          return
        }
      } catch (requestError) {
        if (controller.signal.aborted) return
        if (!(requestError instanceof RecommendationApiError) || requestError.status !== 404) {
          setRecommendationError('Не удалось получить состояние подбора. Повторяем проверку.')
          timer = window.setTimeout(() => void poll(), 2000)
          return
        }
        setRecommendationError('Задача подбора больше недоступна. Можно запустить подбор заново.')
      }
      recommendationAttempt.current = null
      setIsRecommending(false)
      setIsStoppingRecommendation(false)
      setRecommendationJobId(null)
    }

    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [recommendationJobId])

  useEffect(() => {
    if (!libraryImportJobId) return
    let isActive = true

    const poll = async () => {
      try {
        const job = await loadLibraryImport(libraryImportJobId)
        if (!isActive) return
        setLibraryImportLogs(job.logs)
        if (job.status === 'completed') {
          setLibraryImportItems((currentItems) => [
            ...currentItems.filter((item) => !item.candidates.some(
              (candidate) => activeCandidateImportIds.has(candidate.tmdbId),
            )),
            ...(job.result?.items ?? []),
          ])
          setActiveCandidateImportIds(new Set())
          setIsLibraryImportRunning(false)
          setLibraryImportJobId(null)
          setCatalogRevision((revision) => revision + 1)
          return
        }
        if (job.status === 'failed' || job.status === 'cancelled') {
          setLibraryImportError(
            job.error || (job.status === 'cancelled' ? 'Добавление остановлено.' : 'Не удалось добавить фильмы.'),
          )
          setIsLibraryImportRunning(false)
          setIsStoppingLibraryImport(false)
          setLibraryImportJobId(null)
          setCatalogRevision((revision) => revision + 1)
          return
        }
        window.setTimeout(poll, 1000)
      } catch (requestError) {
        if (!isActive) return
        setLibraryImportError(
          requestError instanceof Error ? requestError.message : 'Не удалось получить состояние импорта',
        )
        setIsLibraryImportRunning(false)
        setLibraryImportJobId(null)
      }
    }
    void poll()
    return () => { isActive = false }
  }, [libraryImportJobId, activeCandidateImportIds])

  useEffect(() => {
    document.body.style.overflow = selectedMovie || isRecommendationOpen || isLibraryImportOpen
      ? 'hidden'
      : ''

    return () => {
      document.body.style.overflow = ''
    }
  }, [selectedMovie, isRecommendationOpen, isLibraryImportOpen])

  useEffect(() => {
    if (selectedMovieId === undefined) return

    movieCloseButtonRef.current?.focus()

    return () => {
      movieTriggerRef.current?.focus()
      movieTriggerRef.current = null
    }
  }, [selectedMovieId])

  useEffect(() => {
    if (!selectedPerson) return
    if (selectedPerson.personId === null) return

    const controller = new AbortController()
    loadPerson(selectedPerson.personId, controller.signal)
      .then((person) => {
        if (controller.signal.aborted) return
        setPersonDetails((current) => person.filmographyUnavailable && current?.id === person.id
          && !current.filmographyUnavailable ? current : person)
        setPersonError(person.filmographyUnavailable ? 'Не удалось обновить фильмографию.' : '')
      })
      .catch(() => {
        if (!controller.signal.aborted) setPersonError('Не удалось загрузить карточку человека.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsPersonLoading(false)
      })

    return () => controller.abort()
  }, [selectedPerson, personLoadAttempt, catalogRevision])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isMenuOpen) {
          setIsMenuOpen(false)
          menuToggle.current?.focus()
        } else if (enlargedImage) {
          setEnlargedImage(null)
        } else if (filmographyDetailOpen) {
          setFilmographyDetail(null)
        } else if (selectedPerson) {
          closePerson()
        } else if (isMovieEditing) {
          setIsMovieEditing(false)
          setDraftPersonalRating(null)
          setDraftTagCodes([])
          setDraftComment('')
        } else if (selectedMovie) {
          closeMovie()
        } else if (isRecommendationOpen) {
          closeRecommendation()
        } else if (isLibraryImportOpen) {
          setIsLibraryImportOpen(false)
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [
    selectedMovie,
    selectedPerson,
    isMovieEditing,
    enlargedImage,
    filmographyDetailOpen,
    isRecommendationOpen,
    closeRecommendation,
    isLibraryImportOpen,
    isMenuOpen,
  ])


  const getDownloadState = (tmdbId: number | null, availability: AvailabilityStatus | null) => ({
    requestDownload: tmdbId === null || availability === 'available' ? 'hidden' : requestingMovieId === null ? 'enabled' : 'disabled',
    downloadPending: tmdbId !== null && requestingMovieId === tmdbId,
    downloadResult: tmdbId === null ? undefined : downloadResults[tmdbId],
    downloadRequested: tmdbId !== null && hasBlockingDownloadRequest(activeDownloadIds, tmdbId, availability),
  } as const)
  const getFilmographyDownloadState = (work: PersonFilmographyItem) => getDownloadState(
    work.mediaType === 'movie' ? work.tmdbMovieId : null,
    work.availability,
  )
  const watchedLibrary = useMemo(() => knownMovies.filter(movie => movie.inLibrary && movie.watched), [knownMovies])
  const referenceGenres = useMemo(() => collectGenreOptions(watchedLibrary.flatMap(movie => movie.genreDetails)), [watchedLibrary])
  const [appliedReferenceGenres, setAppliedReferenceGenres] = useState(referenceGenres)
  if (loadedCatalogRevision === catalogRevision && appliedReferenceGenres !== referenceGenres) {
    setAppliedReferenceGenres(referenceGenres)
    const genres = referenceGenres.reconcileSelection(referenceFilters.genres)
    if (genres !== referenceFilters.genres) setReferenceFilters({ ...referenceFilters, genres })
  }
  const referenceResults = useMemo(() => watchedLibrary
    .filter(movie => matchesCatalog(movie, referenceFilters, configuratorSearch, referenceGenres.keyFor))
    .sort((left, right) => compareMovies(left, right, referenceSort)),
  [watchedLibrary, referenceFilters, configuratorSearch, referenceSort, referenceGenres])
  const recommendationGenres = useMemo(() => {
    const byId = new Map<number, { id: number; name: string; names: string[]; types: ('movie' | 'tv')[] }>()
    for (const type of ['movie', 'tv'] as const) {
      for (const genre of genreDictionary?.[type] ?? []) {
        const existing = byId.get(genre.id)
        const names = [genre.name, genre.canonicalName ?? genre.name]
        if (existing) {
          existing.types.push(type)
          existing.names.push(...names)
        } else byId.set(genre.id, { ...genre, names, types: [type] })
      }
    }
    return [...byId.values()].sort((left, right) => compareCatalogNames(left.name, right.name) || left.id - right.id)
  }, [genreDictionary])
  const countryName = (code: string) => regionNames.of(code) ?? constraintOptions?.countries[code] ?? code
  const languageName = (code: string) => languageNames.of(code) ?? constraintOptions?.languages[code] ?? code
  const constraints = constraintSnapshot(configuratorConstraints)
  const { yearFrom, yearTo, country, originalLanguage, ageRating, minTmdbRating } = constraints
  const pickerNeedle = normalizeFilterSearch(pickerSearch)
  const visibleRecommendationGenres = recommendationGenres.filter(genre =>
    (!genrePickerType || genre.types.includes(genrePickerType)) && matchesFilterSearch(pickerNeedle, genre.names))
  const activeGenres = recommendationGenres.flatMap(genre => {
    const state = genreStates.find(item => item.id === genreSelections[genre.id])
    return state && state.id !== 'ignore' ? [{ ...genre, state }] : []
  })
  const hiddenGenreIds = Object.keys(genreSelections).map(Number)
    .filter(id => !activeGenres.some(genre => genre.id === id))
  const hiddenGenreCount = hiddenGenreIds.length
  const requiredGenres = activeGenres.filter(genre => genre.state.id === 'require')
  const categoryTypes = (['movie', 'tv'] as const).filter(type =>
    categorySelections.length === 0 || categorySelections.includes('doc') || categorySelections.includes(type))
  const eligibleTypes = categoryTypes.filter(type => requiredGenres.every(genre => genre.types.includes(type)))
  const categoryGenreConflict = activeGenres.some(genre => !categoryTypes.some(type => genre.types.includes(type)))
  const genreConflict = genreDictionary && hiddenGenreCount
    ? 'Снимите жанры, которых больше нет в справочнике.'
    : categoryGenreConflict || !eligibleTypes.length
      || (categorySelections.length === 1 && categorySelections[0] === 'doc' && genreSelections[99] === 'exclude')
      || (categorySelections.length === 1 && categorySelections[0] === 'movie' && genreSelections[99] === 'require')
      ? 'Жанры несовместимы с выбранной категорией или друг с другом.' : ''
  const supportedAgeRating = (ratingCountry: string, rating: string) =>
    !constraintOptions?.certificationsByType || eligibleTypes.some(type =>
      constraintOptions.certificationsByType?.[type][ratingCountry]?.includes(rating))
  const visibleAgeRatings = constraintPickers?.ageRatings.filter(option =>
    supportedAgeRating(option.country, option.rating) || (option.country === ageRating?.country && option.rating === ageRating.rating))
  const describeConstraints = (value: RecommendationConstraints) => [
    ...(constraintTags?.tags ?? []).filter(tag => value.tagIds.includes(tag.id))
      .map(tag => `${tag.mode === 'exclude' ? 'Исключить' : 'Предпочтение'}: ${tag.label}`),
    value.note && `Уточнение: ${value.note}`,
    value.category && categoryNames[value.category],
    value.yearFrom !== null && `Год выпуска от: ${value.yearFrom}`,
    value.yearTo !== null && `Год выпуска до: ${value.yearTo}`,
    value.country && `Страна производства: ${countryName(value.country)}`,
    value.originalLanguage && `Оригинальный язык: ${languageName(value.originalLanguage)}`,
    value.ageRating && `Возрастной рейтинг: ${countryName(value.ageRating.country)} · ${value.ageRating.rating}`,
    value.minTmdbRating !== null && `Рейтинг TMDB от: ${value.minTmdbRating.toLocaleString('ru-RU')}`,
  ].filter((item): item is string => typeof item === 'string' && item.length > 0)
  const constraintValues = describeConstraints(constraints)
  const hasCriteria = Boolean(configuratorWish.trim() || mood.tagIds.length || mood.experiences.length
    || Object.values(mood.selections).some(selection => selection.length > 0)
    || moodScales.some(({ key }) => mood[key] !== null) || mood.aftertaste.trim() || mood.avoid.trim()
    || searchScope === 'library' || recommendationAvailability
    || referenceSelections.length || activeGenres.length || categorySelections.length || subgenres.length
    || constraintValues.length || constraints.tagIds.length
    || profileOptions.usePersonalPreferences || profileOptions.useLibraryDnaProfile)
  const yearError = [yearFrom, yearTo].some(year => year !== null && (!Number.isInteger(year) || year < 1888 || year > 2200))
    ? 'Укажите целый год от 1888 до 2200.'
    : yearFrom !== null && yearTo !== null && yearFrom > yearTo
      ? 'Начальный год должен быть раньше конечного или совпадать с ним.'
      : ''
  const presetValidationError = yearError || (
    constraints.tagIds.includes('narrative.brisk') && constraints.tagIds.includes('narrative.measured')
      ? 'Выберите один темп повествования: размеренный или динамичный.' : ''
  )
  const tagGenreError = constraints.tagIds.includes('exclude.war')
    && activeGenres.some(({ id, state }) => id === 10752 && state.id === 'require')
    ? 'Исключение «Война» несовместимо с обязательным военным жанром.' : ''
  const constraintError = presetValidationError || tagGenreError
    || (!genreConflict && ageRating && !supportedAgeRating(ageRating.country, ageRating.rating)
    ? 'Возрастной рейтинг несовместим с выбранной категорией или жанрами.' : '')
  const canSubmitRecommendation = !profilesLoading && !genreConflict && !constraintError && hasCriteria
    && (Object.keys(genreSelections).length === 0 || Boolean(genreDictionary))

  const openPreferencePicker = (picker: PreferencePickerKind) => {
    setPickerSearch('')
    setPreferencePicker(picker)
  }

  const setGenreState = (id: number, state: GenreState) => {
    setGenreSelections(current => {
      const next = { ...current }
      if (state === 'ignore') delete next[id]
      else next[id] = state
      return next
    })
  }

  const toggleConstraintTag = (id: string) => {
    setConfiguratorConstraints(current => ({
      ...current,
      tagIds: current.tagIds.includes(id) ? current.tagIds.filter(tagId => tagId !== id) : [...current.tagIds, id].sort(),
    }))
  }

  const technicalDraft: ConfiguratorRecommendationRequest['technical'] = {
    usePersonalPreferences: profileChoices.usePersonalPreferences ?? emptyPreferences.usePersonalPreferences,
    useLibraryDnaProfile: profileChoices.useLibraryDnaProfile ?? emptyPreferences.useLibraryDnaProfile,
    constraints,
    references: referenceSelections.map(({ mediaType, tmdbId, relation, note }) => ({
      mediaType, tmdbId, relation, note: note.trim() || undefined,
    })),
    genres: {
      required: Object.keys(genreSelections).map(Number).filter(id => genreSelections[id] === 'require'),
      preferred: Object.keys(genreSelections).map(Number).filter(id => genreSelections[id] === 'prefer'),
      excluded: Object.keys(genreSelections).map(Number).filter(id => genreSelections[id] === 'exclude'),
    },
    acknowledgedUnverifiedTags: [],
    searchScope,
    availability: recommendationAvailability,
    categories: categorySelections,
    subgenres,
  }
  const hasRecommendationDraft = recommendationCount !== 5
    || JSON.stringify(mood) !== JSON.stringify(emptyMood)
    || JSON.stringify(technicalDraft) !== JSON.stringify(emptyPreferences)

  const applyPreferencesPreset = (preset: PresetOption) => {
    if (preset.preset.kind !== 'technical') return
    const settings = structuredClone(presetPreferences(preset.preset.settings))
    const references = settings.references.map(reference => {
      const movie = watchedLibrary.find(item => item.mediaType === reference.mediaType && item.tmdbId === reference.tmdbId)
      if (!movie) throw new Error(`Ориентир TMDB ${reference.tmdbId} недоступен в просмотренной библиотеке`)
      return { ...reference, movie, note: reference.note ?? '' }
    })
    setReferenceSelections(references)
    setGenreSelections(Object.fromEntries([
      ...settings.genres.required.map(id => [id, 'require']),
      ...settings.genres.preferred.map(id => [id, 'prefer']),
      ...settings.genres.excluded.map(id => [id, 'exclude']),
    ]))
    setProfileChoices({
      usePersonalPreferences: settings.usePersonalPreferences,
      useLibraryDnaProfile: settings.useLibraryDnaProfile,
    })
    setSearchScope(settings.searchScope)
    setRecommendationAvailability(settings.availability)
    const { yearFrom, yearTo, ...values } = settings.constraints
    setConfiguratorConstraints({ ...values, yearFrom: yearFrom?.toString() ?? '', yearTo: yearTo?.toString() ?? '' })
    setCategorySelections(settings.categories)
    setSubgenres(settings.subgenres)
    setAppliedPreset(preset)
  }

  const resetPreferences = () => {
    setConfiguratorConstraints(initialConstraints)
    setSearchScope('all')
    setRecommendationAvailability(null)
    setReferenceSelections([])
    setGenreSelections({})
    setCategorySelections([])
    setSubgenres([])
    setGenrePickerType('')
    setProfileChoices({})
    setConfiguratorSearch('')
    setReferenceFilters(initialFilters)
    setReferenceSort('rating_desc')
    setReferenceVisibleCount(referencePageSize)
    setAppliedPreset(null)
  }

  const changeReference = (id: string, values: Partial<Pick<ReferenceSelection, 'relation' | 'note'>>) => {
    setReferenceSelections(current => current.map(item => referenceKey(item) === id ? { ...item, ...values } : item))
  }

  const getConfiguratorValues = (step: number): string[] => {
    if (step === 0) return [
      configuratorWish.trim(),
      ...moodGroups.flatMap(({ key, label }) => mood.selections[key].length
        ? [`${label} — ${mood.selections[key].join(', ')}`] : []),
      ...moodScales.flatMap(({ key, label }) => mood[key] === null ? [] : [`${label} — ${mood[key]}`]),
    ].filter(Boolean)
    if (step === 1) {
      return referenceSelections.map(({ movie, relation, note }) => [
        `${relation === 'similar' ? 'Похожее на' : 'Не похожее на'}: ${movie.title} (${movie.year})`,
        note.trim(),
      ].filter(Boolean).join(' — '))
    }
    if (step === 2) {
      return activeGenres.map(({ name, state }) => `${state.label}: ${name}`)
    }
    return [
      ...categorySelections.map(category => categoryNames[category]),
      ...subgenres.map(label => `Поджанр — ${label}`),
      ...(searchScope === 'library' ? ['Область поиска — Моя библиотека'] : []),
      ...(recommendationAvailability
        ? [recommendationAvailability === 'on_disk' ? 'Есть на диске' : 'Нет на диске']
        : []),
      ...constraintValues,
    ]
  }

  const resetMood = () => {
    setMood(emptyMood)
    setAppliedMoodPreset(null)
  }

  const goToConfiguratorStep = (step: number) => {
    setConfiguratorStep(step)
    setIsConfiguratorSummary(false)
  }

  const showConfiguratorSummary = () => {
    setIsConfiguratorSummary(true)
  }

  const submitRecommendationRequest = async () => {
    if (isRecommending || recommendationSubmitting.current || !canSubmitRecommendation) return
    const technicalTags = constraints.tagIds
    const unverified = technicalTags.filter(id => id.startsWith('exclude.'))
    if (unverified.length) {
      const labels = unverified.map(id => constraintTags?.tags.find(tag => tag.id === id)?.label ?? id)
      if (!window.confirm(`Нельзя достоверно проверить: ${labels.join(', ')}. Продолжить подбор без этих запретов?`)) return
    }
    recommendationSubmitting.current = true
    showConfiguratorSummary()
    setIsRecommending(true)
    setIsStoppingRecommendation(false)
    setRecommendationError('')
    setRecommendationLogs([])
    try {
      let snapshot = structuredClone<ConfiguratorRecommendationRequestV3>({
        schemaVersion: 3,
        emotional: mood,
        technical: {
          ...technicalDraft, ...profileOptions,
          constraints: { ...technicalDraft.constraints, allowPreviouslyWatched: false },
          acknowledgedUnverifiedTags: unverified,
        },
        limit: recommendationCount,
      })
      const start = (payload: ConfiguratorRecommendationRequestV3) => {
        const serialized = JSON.stringify(payload)
        if (recommendationAttempt.current?.snapshot !== serialized) {
          recommendationAttempt.current = { key: generateUUID(), snapshot: serialized }
        }
        return startRecommendationJob(payload, recommendationAttempt.current.key)
      }
      let job
      try {
        job = await start(snapshot)
      } catch (error) {
        const exclusions = error instanceof RecommendationApiError ? error.unverifiedTextExclusions : undefined
        if (!exclusions?.length) throw error
        const conditions = exclusions.map(({ source, text }) =>
          `${source === 'wish' ? 'Пожелание' : 'Уточнение'} — «${text}»`)
        if (!window.confirm(`Не удалось проверить запреты:\n${conditions.join('\n')}\nПродолжить подбор без этих условий?`)) {
          setIsRecommending(false)
          setIsConfiguratorSummary(false)
          return
        }
        snapshot = { ...snapshot, acknowledgedTextExclusions: exclusions }
        job = await start(snapshot)
      }
      setSubmittedRecommendation(snapshot)
      setRecommendationJobId(job.jobId)
      setRecommendationLogs(job.logs)
    } catch (requestError) {
      setRecommendationError(
        requestError instanceof Error
          ? requestError.message
          : 'Не удалось подобрать фильмы',
      )
      setIsRecommending(false)
    } finally {
      recommendationSubmitting.current = false
    }
  }

  const submitLibraryImport = async () => {
    if (!libraryImportText.trim() || isLibraryImportRunning) return
    setLibraryImportError('')
    setLibraryImportItems([])
    setSelectedImportCandidateIds(new Set())
    setLibraryImportLogs([])
    setIsLibraryImportRunning(true)
    setIsStoppingLibraryImport(false)
    try {
      const job = await startLibraryImport(libraryImportText.trim())
      setLibraryImportJobId(job.jobId)
      setLibraryImportLogs(job.logs)
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось запустить добавление фильмов',
      )
      setIsLibraryImportRunning(false)
    }
  }

  const submitSelectedImportCandidates = async (ids = [...selectedImportCandidateIds]) => {
    if (ids.length === 0 || isLibraryImportRunning) return
    setLibraryImportError('')
    setIsLibraryImportRunning(true)
    setIsStoppingLibraryImport(false)
    try {
      const job = await startCandidateLibraryImport(ids)
      setActiveCandidateImportIds(new Set(ids))
      setLibraryImportJobId(job.jobId)
      setLibraryImportLogs(job.logs)
      setSelectedImportCandidateIds(new Set())
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось добавить выбранные фильмы',
      )
      setIsLibraryImportRunning(false)
    }
  }

  const stopLibraryImport = async () => {
    if (!libraryImportJobId || isStoppingLibraryImport) return
    setIsStoppingLibraryImport(true)
    try {
      const job = await cancelLibraryImport(libraryImportJobId)
      setLibraryImportLogs(job.logs)
    } catch (requestError) {
      setLibraryImportError(
        requestError instanceof Error ? requestError.message : 'Не удалось остановить добавление',
      )
      setIsStoppingLibraryImport(false)
    }
  }

  const stopRecommendationRequest = async () => {
    if (!recommendationJobId || isStoppingRecommendation) return
    setIsStoppingRecommendation(true)
    try {
      const job = await cancelRecommendationJob(recommendationJobId)
      setRecommendationLogs(job.logs)
    } catch (requestError) {
      setRecommendationError(
        requestError instanceof Error
          ? requestError.message
          : 'Не удалось остановить подбор',
      )
      setIsStoppingRecommendation(false)
    }
  }

  const applyUserData = async (
    movie: MovieView,
    changes: MovieUserDataUpdate,
  ) => {
    try {
      const updatedMovie = await saveUserData(movie.id, changes)
      setSelectedMovie(current => current?.id === updatedMovie.id ? updatedMovie : current)
      setKnownMovies((currentMovies) => {
        const exists = currentMovies.some((item) => item.id === updatedMovie.id)
        return exists
          ? currentMovies.map((item) =>
              item.id === updatedMovie.id ? updatedMovie : item,
            )
          : [...currentMovies, updatedMovie]
      })
      setMediaCatalog(current => current?.movies ? {
        ...current,
        movies: current.movies.map(item => item.id === updatedMovie.id ? updatedMovie : item),
      } : current)
      if (updatedMovie.inLibrary !== movie.inLibrary) {
        setCatalogRevision(revision => revision + 1)
      }
      setError('')
      return updatedMovie
    } catch {
      setError(changes.watched === undefined
        ? 'Не удалось сохранить личные отметки.'
        : 'Не удалось изменить статус просмотра.')
      return false
    }
  }

  const startMovieEditing = () => {
    if (!selectedMovie) return
    setDraftPersonalRating(selectedMovie.personalRating)
    setDraftTagCodes(selectedMovie.feedbackTagCodes)
    setDraftComment(selectedMovie.comment)
    setIsMovieEditing(true)
  }

  const cancelMovieEditing = () => {
    setIsMovieEditing(false)
    setDraftPersonalRating(null)
    setDraftTagCodes([])
    setDraftComment('')
  }

  const saveMovieEditing = async () => {
    if (!selectedMovie) return
    const saved = await applyUserData(selectedMovie, {
      personalRating: draftPersonalRating,
      tagCodes: draftTagCodes,
      comment: draftComment.trim(),
    })
    if (saved) cancelMovieEditing()
  }

  const rememberActiveDownloads = (ids: number[]) => {
    setActiveDownloadIds((current) => new Set([...current, ...ids]))
  }

  const submitDownloadRequest = async (
    tmdbMovieId: number, review?: { attempt: DownloadReviewItem; decision: DownloadReviewDecision },
  ) => {
    if (requestInFlight.current) return
    requestInFlight.current = true
    setRequestingMovieId(tmdbMovieId)
    if (!review) setDownloadResults((current) => ({ ...current, [tmdbMovieId]: undefined }))
    try {
      const confirmed = review
        ? [await reviewDownload(review.attempt, review.decision)]
        : await requestMoviesByTmdb([tmdbMovieId])
      rememberActiveDownloads(confirmed.map(({ downloadRequest }) => downloadRequest.tmdbMovieId))
      setDownloadResults((current) => ({
        ...current, [tmdbMovieId]: { error: null, confirmedManually: review?.decision === 'found' },
      }))
    } catch (error) {
      const feedback: DownloadFeedback = {
        error: error instanceof DownloadDeliveryError
          ? error.message
          : 'Не удалось отправить запрос на загрузку. Попробуйте ещё раз.',
        review: error instanceof DownloadDeliveryError
          ? error.reviewRequired.find((attempt) => attempt.tmdbMovieId === tmdbMovieId)
          : undefined,
      }
      setDownloadResults((current) => ({ ...current, [tmdbMovieId]: feedback }))
    } finally {
      requestInFlight.current = false
      setRequestingMovieId(null)
    }
  }

  const submitDownloadReview = (attempt: DownloadReviewItem, decision: DownloadReviewDecision) => {
    void submitDownloadRequest(attempt.tmdbMovieId, { attempt, decision })
  }

  const toggleTasteTag = (tag: TasteTagDefinition) => {
    setDraftTagCodes((currentCodes) => {
      if (currentCodes.includes(tag.code)) {
        return currentCodes.filter((code) => code !== tag.code)
      }
      let nextCodes = [...currentCodes]
      if (tag.category === 'outcome') {
        nextCodes = nextCodes.filter((code) => !code.startsWith('outcome:'))
      }
      if (tag.category === 'strength' || tag.category === 'weakness') {
        const aspect = tag.code.split(':')[1]
        const opposite = tag.category === 'strength' ? 'weakness' : 'strength'
        nextCodes = nextCodes.filter((code) => code !== `${opposite}:${aspect}`)
      }
      return [...nextCodes, tag.code]
    })
  }

  function openConnectionDialog(kind: 'telegram' | 'api') {
    setIsMenuOpen(false)
    setConnectionDialog(kind)
  }

  function closeConnectionDialog() {
    setConnectionDialog(null)
    requestAnimationFrame(() => menuToggle.current?.focus())
  }

  return (
    <div className="app-shell">
      {isMenuOpen && (
        <div
          className="menu-overlay"
          onClick={() => { setIsMenuOpen(false); menuToggle.current?.focus() }}
        />
      )}

      <aside ref={settingsSidebar} id="settings-sidebar" inert={!isMenuOpen} className={`sidebar ${isMenuOpen ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <div className="brand-icon">C</div>
          <span>CineLibrary</span>
        </div>

        <nav aria-label="Настройки" className="settings-navigation">
          <div className="sidebar-label">Настройки</div>
          {([
            ['telegram', 'Telegram-бот', 'Бот и уведомления', 'M21 3 3 10l7 3 3 7 8-17ZM10 13l6-6'],
            ['api', 'Внешние API', 'Replicate и TMDB', 'M15 3a6 6 0 0 0-5.6 8.2L3 17.6V21h3.4l1.5-1.5v-2h2v-2l2.1-2.1A6 6 0 1 0 15 3Zm2 4h.01'],
          ] as const).map(([kind, title, description, icon]) => (
            <button key={kind} type="button" className="nav-item settings-link" aria-haspopup="dialog"
              aria-expanded={connectionDialog === kind}
              onClick={() => openConnectionDialog(kind)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>
              <span><strong>{title}</strong><small>{description}</small></span>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
            </button>
          ))}
        </nav>
      </aside>


      <main className="main-content">
        <header className="topbar">
          <button
            ref={menuToggle} className="menu-toggle"
            aria-expanded={isMenuOpen} aria-controls="settings-sidebar"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
            aria-label="Открыть меню"
          >
            ☰
          </button>

          <div className="breadcrumb">
            Моя коллекция / Главная
          </div>

          <div className="profile">
            <div className="profile-avatar">U</div>
          </div>
        </header>

        <section className="welcome-section">
          <CineLibraryHero />

          <div className="welcome-actions">
            <button
              className="library-import-button"
              title="Добавить просмотренные фильмы" onClick={() => setIsLibraryImportOpen(true)}
            >
              Добавить фильмы
            </button>
            <MediaSyncDialog onCatalogRefresh={() => setCatalogRevision((revision) => revision + 1)}
              onSelectStatus={showMediaStatus} />
            <button
              ref={recommendationOpener}
              className="add-button"
              onClick={() => {
                setProfileAvailability(null)
                setProfileAvailabilityFailed(false)
                setIsRecommendationOpen(true)
              }}
            >
              {recommendationResult ? 'Открыть рекомендации'
                : isRecommending ? 'Открыть подбор'
                  : hasRecommendationDraft ? 'Продолжить подбор' : 'Подобрать фильмы'}
            </button>
          </div>
        </section>

        <section className="content-section">
          <div className="section-heading">
            <div>
              <h2 ref={libraryHeading} tabIndex={-1}>{mediaStatus ? availabilityLabels[mediaStatus] : 'Моя библиотека'}</h2>

              {!catalogLoading && <p aria-live="polite">Найдено: {movies.length} из {catalogMovies.length}</p>}
            </div>
            <button type="button" className="catalog-trigger"
              onClick={() => showMediaStatus(mediaStatus ? '' : 'available')}>
              {mediaStatus ? 'Моя библиотека' : 'На диске'}
            </button>
          </div>
          <CatalogControls key={mediaStatus} f={filters} change={(next) => { setWatchNotice(null); setFilters(next) }}
            genres={knownGenres.options} search={search}
            setSearch={(next) => { setWatchNotice(null); setSearch(next) }} sort={sort} setSort={setSort} />

          <div className="catalog-watch-notice" role="status">
            {watchNotice && filters.watch && watchNotice.watched !== (filters.watch === 'yes')
              ? `«${watchNotice.title}» теперь в статусе «${watchLabels[watchNotice.watched ? 'yes' : 'no']}» и скрыт фильтром просмотра.`
              : null}
          </div>

          {catalogError && <div className="library-message error-message">{catalogError}</div>}

          {catalogLoading && (
            <div className="library-message">{mediaStatus ? 'Загрузка медиатеки…' : 'Загрузка библиотеки…'}</div>
          )}

          {!catalogLoading && !catalogError && movies.length === 0 && (
            <div className="library-message">Фильмы не найдены.</div>
          )}

          <div className="movie-grid">
            {movies.map((movie) => {
              const availability = catalogAvailability(movie.availability)
              return <article
                className="movie-card"
                key={movie.id}
              >
                <button
                  className="movie-poster-button"
                  onClick={() => openMovie(movie)}
                  aria-label={`Подробнее о фильме ${movie.title}`}
                >
                  <div
                    className="movie-poster"
                  >
                    <img
                      src={movie.poster ?? undefined}
                      alt={movie.title}
                    />

                    {movie.tmdbRating !== null && <div className="movie-rating" aria-label={`Рейтинг TMDB ${movie.tmdbRating}`}>★ {movie.tmdbRating.toFixed(1)}</div>}
                  </div>
                </button>

                <div className="movie-info">
                  <h3 title={movie.title}>{movie.title}</h3>

                  <p>
                    {movie.year} · {movie.genre}
                  </p>
                  <div className="catalog-statuses">
                    <span className={'disk-' + availability} title={availabilityDescriptions[availability]}>
                      <CatalogIcon name="film"/>{availabilityLabels[availability]}
                    </span>
                    <span className={movie.hasPersonalMarks ? 'personal-marks-present' : undefined} title={marksDescription}>
                      <CatalogIcon name={movie.hasPersonalMarks ? 'marked' : 'empty'}/>{marksLabels[movie.hasPersonalMarks ? 'yes' : 'no']}
                    </span>
                  </div>
                  {(movie.inLibrary || movie.availability === 'available') && <div className="catalog-actions">
                  <button type="button" className={movie.watched ? 'watch-status-button' : 'watch-status-button watch-wanted'}
                    aria-label={`${movie.title}: ${!movie.inLibrary ? 'отметить просмотренным'
                      : movie.watched ? 'отметить «Хочу посмотреть»' : 'отметить «Посмотрел»'}`}
                    disabled={changingWatchId !== null}
                    onClick={async () => {
                      setChangingWatchId(movie.id)
                      setWatchNotice(null)
                      try {
                        const saved = await applyUserData(movie, { watched: !movie.watched })
                        if (saved) setWatchNotice(saved)
                      }
                      finally { setChangingWatchId(null) }
                    }}>
                    <CatalogIcon name={movie.watched ? 'eye' : 'bookmark'}/>
                    <span>{changingWatchId === movie.id ? 'Сохраняем…'
                      : !movie.inLibrary ? 'Отметить просмотренным' : watchLabels[movie.watched ? 'yes' : 'no']}</span>
                  </button>
                    {movie.inLibrary && <CatalogMenu label={'Действия: '+movie.title} value="⋮">{close =>
                      <button className="catalog-delete" disabled={changingWatchId !== null} onClick={async () => {
                        close()
                        if (!window.confirm('Удалить «'+movie.title+'» из личной библиотеки? Просмотр, оценка, теги и комментарий будут удалены. Файлы на диске сохранятся.')) return
                        try {
                          const response = await fetch('/api/movies/'+movie.id+'/library-entry', {method:'DELETE'})
                          if (!response.ok) throw new Error()
                          setKnownMovies(items => items.filter(item => item.id !== movie.id))
                          setCatalogRevision(revision => revision+1)
                        } catch { setError('Не удалось удалить фильм из личной библиотеки.') }
                      }}><CatalogIcon name="trash"/>Удалить из каталога</button>}</CatalogMenu>}
                  </div>}
                </div>
              </article>
            })}
          </div>
        </section>
      </main>

      {isLibraryImportOpen && (
        <div
          className="movie-modal-overlay"
          onClick={() => setIsLibraryImportOpen(false)}
        >
          <section
            className="movie-modal library-import-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="library-import-title"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="movie-modal-close"
              onClick={() => setIsLibraryImportOpen(false)}
              aria-label="Закрыть добавление фильмов"
            >
              ×
            </button>
            <div className="eyebrow">MOVIE LIBRARIAN 1</div>
            <h2 id="library-import-title">Добавить просмотренные фильмы</h2>
            <label className="library-import-field">
              <span>Список фильмов</span>
              <textarea
                rows={10}
                value={libraryImportText}
                disabled={isLibraryImportRunning}
                onChange={(event) => setLibraryImportText(event.target.value)}
                placeholder="Вставьте список фильмов"
              />
            </label>

            {libraryImportLogs.length > 0 && (
              <div className="recommendation-log" aria-live="polite">
                <strong>Ход добавления</strong>
                <ol>
                  {libraryImportLogs.map((entry) => (
                    <li key={entry.sequence}>
                      <time>{new Date(entry.createdAt).toLocaleTimeString('ru-RU')}</time>
                      <span>{entry.message}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {libraryImportItems.length > 0 && (
              <div className="library-import-results">
                {libraryImportItems.map((item, index) => (
                  <article key={`${item.inputText}-${index}`}>
                    <strong>{item.title || item.inputText}</strong>
                    <span>
                      {item.status === 'imported' && 'Добавлен в дневник'}
                      {item.status === 'updated' && 'Уже был в базе — отмечен просмотренным'}
                      {item.status === 'ambiguous' && 'Не удалось однозначно определить'}
                      {item.status === 'not_found' && 'Не найден'}
                      {item.status === 'failed' && 'Ошибка обработки'}
                    </span>
                    {item.issues.length > 0 && <small>{item.issues.join(' ')}</small>}
                    {item.status === 'ambiguous' && item.candidates.length > 0 && (
                      <div className="library-import-candidates">
                        <strong>Выберите подходящий вариант</strong>
                        <div>
                          {item.candidates.map((candidate) => {
                            const selected = selectedImportCandidateIds.has(candidate.tmdbId)
                            return (
                              <label
                                className={selected ? 'is-selected' : ''}
                                key={candidate.tmdbId}
                              >
                                <input
                                  type="checkbox"
                                  checked={selected}
                                  disabled={isLibraryImportRunning}
                                  onChange={() => setSelectedImportCandidateIds((currentIds) => {
                                    const nextIds = new Set(currentIds)
                                    if (nextIds.has(candidate.tmdbId)) {
                                      nextIds.delete(candidate.tmdbId)
                                    } else {
                                      nextIds.add(candidate.tmdbId)
                                    }
                                    return nextIds
                                  })}
                                />
                                <span>
                                  <b>{candidate.originalTitle}</b>
                                  <small>{candidate.releaseYear || 'Год неизвестен'}</small>
                                </span>
                              </label>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}

            {libraryImportError && (
              <p className="configurator-error">{libraryImportError}</p>
            )}

            <div className="configurator-actions">
              {isLibraryImportRunning ? (
                <button
                  type="button"
                  className="configurator-stop"
                  disabled={isStoppingLibraryImport}
                  onClick={stopLibraryImport}
                >
                  {isStoppingLibraryImport ? 'Останавливаем…' : 'Прервать'}
                </button>
              ) : (
                <button
                  type="button"
                  className="configurator-primary"
                  disabled={!libraryImportText.trim()}
                  onClick={submitLibraryImport}
                >
                  Добавить фильмы
                </button>
              )}
            </div>
            {!isLibraryImportRunning && selectedImportCandidateIds.size > 0 && (
              <div className="library-import-batch-action">
                <span>Выбрано вариантов: {selectedImportCandidateIds.size}</span>
                <button type="button" onClick={() => void submitSelectedImportCandidates()}>
                  Добавить выбранные в каталог
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {isRecommendationOpen && (
        <div
          className="recommendation-overlay"
          onClick={closeRecommendation}
        >
          <section
            className={`recommendation-modal ${
              recommendationResult ? 'has-results' : ''
            }`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="recommendation-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key !== 'Tab' || event.defaultPrevented) return
              const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
                'button, input, select, textarea, summary, a[href], [tabindex]',
              )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
                && (element.tagName === 'SUMMARY' || !element.closest('details:not([open])'))
                && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible')
              const first = focusable[0]
              const last = focusable.at(-1)
              const boundary = event.shiftKey ? first : last
              const next = event.shiftKey ? last : first
              if (next && document.activeElement === boundary) {
                event.preventDefault()
                next.focus()
              }
            }}
          >
            <button
              type="button"
              className="movie-modal-close"
              onClick={closeRecommendation}
              aria-label="Закрыть подбор фильмов"
            >
              ×
            </button>

            <header className="recommendation-header">
              <h2 id="recommendation-title" ref={recommendationHeading} tabIndex={-1}>
                {recommendationResult ? 'Рекомендации' : 'Подбор кино'}
              </h2>
            </header>

            {!recommendationResult && (
              <nav className="configurator-steps configurator-tabs" role="tablist" aria-label="Разделы подбора кино"
                onKeyDown={event => {
                  if (isRecommending || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
                  const focused = buttons.indexOf(document.activeElement as HTMLButtonElement)
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : focused === 0 ? 1 : 0
                  event.preventDefault()
                  goToConfiguratorStep(next)
                  requestAnimationFrame(() => buttons[next]?.focus())
                }}>
                {['Настроение', 'Предпочтение'].map((label, index) => (
                  <button
                    key={label}
                    id={`configurator-tab-${index}`}
                    type="button"
                    role="tab"
                    aria-selected={!isConfiguratorSummary && index === Number(configuratorStep > 0)}
                    aria-controls={index === Number(configuratorStep > 0) && !isConfiguratorSummary ? 'configurator-panel' : undefined}
                    tabIndex={index === Number(configuratorStep > 0) ? 0 : -1}
                    disabled={isRecommending}
                    onClick={() => goToConfiguratorStep(index === 0 ? 0 : Math.max(configuratorStep, 1))}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            )}

            {recommendationResult ? (
              <RecommendationResults
                key={recommendationResult.sessionId}
                result={recommendationResult}
                requestedCount={submittedRecommendation?.limit ?? recommendationCount}
                knownMovies={knownMovies}
                activeDownloadIds={activeDownloadIds}
                onDownloadsConfirmed={rememberActiveDownloads}
                onBack={() => setRecommendationResult(null)}
              />
            ) : isConfiguratorSummary ? (
              <section className="configurator-page">
                <div className="configurator-content configurator-summary" ref={configuratorContent}>
                  <h3 ref={configuratorHeading} tabIndex={-1}>Параметры подбора</h3>
                  {configuratorCards.map((card, index) => {
                    const values = getConfiguratorValues(index)
                    return (
                    <article key={card.id}>
                      <div>
                        <strong>{card.title}</strong>
                        {values.length > 0
                          ? <ul>{values.map((value, position) => <li key={position}>{value}</li>)}</ul>
                          : <small>Не задано</small>}
                        {index === 2 && hiddenGenreCount > 0 && (
                          <small>За пределами выбранной категории · {hiddenGenreCount}</small>
                        )}
                        {index === 0 && configuratorProfiles.map((profile) => (
                          <small key={profile.option}>
                            {profile.summaryLabel} — {profileStatus(profile)}
                          </small>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={isRecommending}
                        onClick={() => goToConfiguratorStep(index)}
                        aria-label={`Изменить: ${card.title}`}
                      >
                        Изменить
                      </button>
                    </article>
                    )
                  })}

                  {recommendationLogs.length > 0 && (
                    <div className="recommendation-log" aria-live="polite">
                      <strong>Ход подбора</strong>
                      <ol>
                        {recommendationLogs.map((entry) => (
                          <li key={entry.sequence}>
                            <time>
                              {new Date(entry.createdAt).toLocaleTimeString('ru-RU')}
                            </time>
                            <span>{entry.message}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                  {recommendationError && (
                    <p className="configurator-error">{recommendationError}</p>
                  )}
                  {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                  {constraintError && <p className="configurator-error" role="alert">{constraintError}</p>}
                  {!hasCriteria && !profilesLoading && (
                    <p className="configurator-search-hint">Добавьте пожелание, ориентир, жанр или ограничение.</p>
                  )}

                  <label className="recommendation-count">
                    <span>Количество фильмов</span>
                    <select
                      value={recommendationCount}
                      disabled={isRecommending}
                      onChange={(event) =>
                        setRecommendationCount(Number(event.target.value))
                      }
                    >
                      {[3, 5, 10].map((count) => (
                        <option value={count} key={count}>{count}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="configurator-actions">
                  <button
                    type="button"
                    className="configurator-secondary"
                    disabled={isRecommending}
                    onClick={() => {
                      resetMood()
                      resetPreferences()
                      configuratorTabScroll.current = [0, 0]
                      goToConfiguratorStep(0)
                      setRecommendationCount(5)
                      setSubmittedRecommendation(null)
                      setRecommendationError('')
                      setRecommendationLogs([])
                    }}
                  >
                    Начать заново
                  </button>
                  {isRecommending ? (
                    <button
                      type="button"
                      className="configurator-stop"
                      disabled={isStoppingRecommendation}
                      onClick={stopRecommendationRequest}
                    >
                      {isStoppingRecommendation ? 'Останавливаем…' : 'Прервать'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="configurator-primary"
                      onClick={submitRecommendationRequest}
                      disabled={!canSubmitRecommendation}
                    >
                      Подобрать кино
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="configurator-page" id="configurator-panel" role="tabpanel"
                aria-labelledby={`configurator-tab-${Number(configuratorStep > 0)}`}>
                <div className="configurator-content configurator-card" ref={configuratorContent}
                  onScroll={event => { configuratorTabScroll.current[Number(configuratorStep > 0)] = event.currentTarget.scrollTop }}>
                  <div className="configurator-card-heading">
                    <h3 ref={configuratorHeading} tabIndex={-1}>
                      {configuratorStep === 0 ? 'Что вы хотите почувствовать?' : 'Что учесть при подборе?'}
                    </h3>
                  </div>

                  {configuratorStep === 0 && (
                    <>
                      <RecommendationPresets
                        key="emotional"
                        builtins={[...builtinMoodPresets,
                          ...(constraintTags?.builtinPresets?.map(preset => projectLegacyPreset(preset, 'emotional')) ?? [])]}
                        active={appliedMoodPreset}
                        draft={{ kind: 'emotional', scaleVersion: 3, settings: mood }}
                        draftChanged={JSON.stringify(mood) !== JSON.stringify(appliedMoodPreset?.preset.kind === 'emotional'
                          ? presetMood(appliedMoodPreset.preset) : emptyMood)}
                        validationError=""
                        projectLegacy={projectLegacyPreset}
                        describe={preset => {
                          if (preset.kind !== 'emotional') return []
                          const settings = presetMood(preset)
                          return [
                            settings.wish,
                            ...Object.values(settings.selections).flat(),
                            ...settings.experiences.map(id => recommendationExperiences[id]),
                            ...settings.tagIds.map(id => constraintTags?.tags.find(tag => tag.id === id)?.label ?? id),
                            ...moodScales.flatMap(({ key, label }) => settings[key] === null ? [] : [`${label} — ${settings[key]}`]),
                            settings.aftertaste, settings.avoid,
                          ].filter(Boolean)
                        }}
                        apply={preset => {
                          if (preset.preset.kind !== 'emotional') return
                          setMood(structuredClone(presetMood(preset.preset)))
                          setAppliedMoodPreset(preset)
                        }}
                        setActive={setAppliedMoodPreset}
                        reset={resetMood}
                      >
                        {moodGroups.map(({ key, label, options }) => (
                          <details key={key} className="configurator-mood-group" open={key === 'impressions'} data-negative={key === 'unwanted'}>
                            <summary>
                              {label}
                              {mood.selections[key].length > 0 && (
                                <span className="configurator-mood-selected">{mood.selections[key].join(' · ')}</span>
                              )}
                            </summary>
                            <div className="configurator-mood-experiences" data-negative={key === 'unwanted'}>
                              {options.map(option => (
                                <button key={option} type="button" aria-pressed={mood.selections[key].includes(option)}
                                  onClick={() => setMood(current => {
                                    const selected = current.selections[key]
                                    return { ...current, selections: { ...current.selections, [key]: selected.includes(option)
                                      ? selected.filter(value => value !== option)
                                      : options.filter(value => value === option || selected.includes(value)) } }
                                  })}
                                >{option}</button>
                              ))}
                            </div>
                          </details>
                        ))}
                        {(mood.tagIds.length > 0 || mood.experiences.length > 0 || mood.aftertaste || mood.avoid) && (
                          <details className="configurator-mood-group">
                            <summary>Характеристики из старого пресета</summary>
                            <ul>{[...mood.experiences.map(id => recommendationExperiences[id]),
                              ...mood.tagIds.map(id => constraintTags?.tags.find(tag => tag.id === id)?.label ?? id),
                              mood.aftertaste, mood.avoid].filter(Boolean).map((value, index) => <li key={index}>{value}</li>)}</ul>
                            <button type="button" className="configurator-secondary" onClick={() => setMood(current => ({
                              ...current, tagIds: [], experiences: [], aftertaste: '', avoid: '',
                            }))}>Убрать старые характеристики</button>
                          </details>
                        )}
                        <label className="configurator-wish">
                          <span>Дополнительное пожелание</span>
                          <textarea rows={3} maxLength={4000} value={configuratorWish}
                            onChange={event => setMood(current => ({ ...current, wish: event.target.value }))} />
                        </label>
                        {moodScales.map(({ key, label, min, max }) => {
                          const value = mood[key]
                          return (
                            <div className="configurator-mood-scale" key={key}>
                              <div className="configurator-mood-scale-heading">
                                <label htmlFor={key}>{label}</label>
                                <span>{value ?? 'Не задано'}</span>
                              </div>
                              <input id={key} type="range" min={0} max={10} step={1} value={value ?? 5}
                                data-unset={value === null}
                                aria-label={label}
                                aria-valuetext={value === null ? 'Не задано' : `${value} из 10`}
                                onChange={event => {
                                  const next = event.currentTarget.valueAsNumber as SessionMoodScale
                                  setMood(current => ({ ...current, [key]: next }))
                                }}
                                onClick={() => {
                                  if (value === null) setMood(current => current[key] === null
                                    ? { ...current, [key]: 5 } : current)
                                }} />
                              <div className="configurator-mood-scale-heading">
                                <span>{min}</span><span>{max}</span>
                              </div>
                              <button type="button" className="configurator-secondary" disabled={value === null}
                                aria-label={`Не учитывать: ${label}`}
                                onClick={() => setMood(current => ({ ...current, [key]: null }))}
                              >Не учитывать</button>
                            </div>
                          )
                        })}
                      </RecommendationPresets>
                    </>
                  )}
                  {configuratorStep > 0 && (
                      <RecommendationPresets
                        key="technical"
                        builtins={constraintTags?.builtinPresets?.map(preset => projectLegacyPreset(preset, 'technical')) ?? []}
                        active={appliedPreset}
                        draft={{ kind: 'technical', settings: technicalDraft }}
                        draftChanged={Boolean(presetValidationError) || (
                          JSON.stringify(technicalDraft) !== JSON.stringify(appliedPreset?.preset.kind === 'technical'
                            ? presetPreferences(appliedPreset.preset.settings) : emptyPreferences)
                        )}
                        validationError={constraintError || genreConflict}
                        projectLegacy={projectLegacyPreset}
                        describe={preset => preset.kind === 'technical' ? [
                          ...describeConstraints(preset.settings.constraints),
                          ...(preset.settings.categories ?? []).map(category => categoryNames[category]),
                          ...(preset.settings.subgenres ?? []).map(label => `Поджанр — ${label}`),
                          ...(preset.settings.searchScope === 'library' ? ['Моя библиотека'] : []),
                          ...(preset.settings.availability === 'on_disk' ? ['Есть на диске'] : []),
                          ...(preset.settings.availability === 'off_disk' ? ['Нет на диске'] : []),
                          ...Object.entries(preset.settings.genres).flatMap(([state, ids]) => ids.map(id => {
                            const label = state === 'required' ? 'Обязательно' : state === 'preferred' ? 'Желательно' : 'Исключить'
                            return `${label}: ${recommendationGenres.find(genre => genre.id === id)?.name ?? id}`
                          })),
                          ...(preset.settings.references.length ? [`Ориентиры: ${preset.settings.references.length}`] : []),
                        ] : []}
                        apply={applyPreferencesPreset}
                        setActive={setAppliedPreset}
                        reset={resetPreferences}
                      >
                        <div className="configurator-constraints">
                          <label>
                            <span>Где искать</span>
                            <select value={searchScope}
                              onChange={event => setSearchScope(event.target.value === 'library' ? 'library' : 'all')}>
                              <option value="all">Везде</option>
                              <option value="library">Моя библиотека</option>
                            </select>
                          </label>
                          <label>
                            <span>Наличие на диске</span>
                            <select value={recommendationAvailability ?? ''} onChange={event => {
                              const value = event.target.value
                              setRecommendationAvailability(value === 'on_disk' || value === 'off_disk' ? value : null)
                            }}>
                              <option value="">Не учитывать</option>
                              <option value="on_disk">Есть на диске</option>
                              <option value="off_disk">Нет на диске</option>
                            </select>
                          </label>
                          {recommendationAvailability && <small>Учитываются карточки с подтверждённым статусом медиатеки.</small>}
                        </div>
                        <details className="configurator-mood-details">
                          <summary>Персонализация</summary>
                          <div className="configurator-profiles">
                            {configuratorProfiles.map((profile) => {
                              const available = Boolean(profileAvailability?.[profile.availability])
                              const showUnavailable = !profilesLoading && !profileAvailabilityFailed && !available
                              return (
                                <div key={profile.option}>
                                  <label>
                                    <input
                                      type="checkbox"
                                      role="switch"
                                      disabled={!available}
                                      checked={profileOptions[profile.option]}
                                      aria-describedby={showUnavailable ? profile.option : undefined}
                                      onChange={(event) => {
                                        const checked = event.target.checked
                                        setProfileChoices((choices) => ({ ...choices, [profile.option]: checked }))
                                      }}
                                    />
                                    <span>{profile.label}</span>
                                  </label>
                                  {showUnavailable && <small id={profile.option}>{profile.unavailable}</small>}
                                </div>
                              )
                            })}
                            <div role="status">
                              {profilesLoading && <small>Проверяем доступность профилей…</small>}
                              {profileAvailabilityFailed && <small>Не удалось проверить доступность профилей.</small>}
                            </div>
                          </div>
                        </details>

                        <>
                          <button type="button" className="configurator-secondary" onClick={() => openPreferencePicker('references')}>Фильмы-ориентиры</button>
                          {referenceSelections.length > 0 && <div className="configurator-picker-chips">
                            {referenceSelections.map(item => (
                              <button key={referenceKey(item)} type="button" className="configurator-secondary"
                                aria-label={`Снять ориентир: ${item.movie.title}`}
                                onClick={() => setReferenceSelections(current => current.filter(value => referenceKey(value) !== referenceKey(item)))}
                              >{item.movie.title} ×</button>
                            ))}
                          </div>}
                          {preferencePicker === 'references' && <PreferencePicker title="Фильмы-ориентиры" close={() => setPreferencePicker(null)}>
                        <div className="configurator-selector">
                          <div className="configurator-library-controls">
                            <input
                              type="search"
                              value={configuratorSearch}
                              onChange={(event) => {
                                setConfiguratorSearch(event.target.value)
                                setReferenceVisibleCount(referencePageSize)
                              }}
                              placeholder="Название, актёр или режиссёр"
                              aria-label="Поиск ориентира среди просмотренных"
                            />
                            <CatalogCategoryMenu category={referenceFilters.category} change={(category) => {
                              setReferenceFilters((filters) => ({ ...filters, category }))
                              setReferenceVisibleCount(referencePageSize)
                            }} />
                            <CatalogGenresMenu genres={referenceGenres.options} value={referenceFilters} change={(value) => {
                              setReferenceFilters((filters) => ({ ...filters, ...value }))
                              setReferenceVisibleCount(referencePageSize)
                            }} />
                            <CatalogSortMenu sort={referenceSort} includeMarks={false} change={(sort) => {
                              setReferenceSort(sort)
                              setReferenceVisibleCount(referencePageSize)
                            }} />
                          </div>
                          {referenceSelections.length > 0 && (
                            <div className="configurator-reference-list">
                              <h4>Выбранные ориентиры</h4>
                              {referenceSelections.map((item) => {
                                const key = referenceKey(item)
                                return (
                                  <article className="configurator-reference" key={key}>
                                    <div className="configurator-reference-row">
                                      <ReferenceMovieInfo movie={item.movie} />
                                      <select
                                        aria-label={'Полярность: ' + item.movie.title}
                                        value={item.relation}
                                        onChange={(event) => changeReference(key, {
                                          relation: event.target.value === 'avoid' ? 'avoid' : 'similar',
                                        })}
                                      >
                                        <option value="similar">Положительный</option>
                                        <option value="avoid">Отрицательный</option>
                                      </select>
                                      <button
                                        type="button"
                                        className="configurator-secondary"
                                        aria-label={'Удалить: ' + item.movie.title}
                                        onClick={() => setReferenceSelections((current) =>
                                          current.filter((selection) => referenceKey(selection) !== key))}
                                      >
                                        Удалить
                                      </button>
                                    </div>
                                    <input
                                      type="text"
                                      aria-label={'Пояснение: ' + item.movie.title}
                                      placeholder={item.relation === 'similar' ? 'Что понравилось? (необязательно)'
                                        : 'Чего избегать? (необязательно)'}
                                      maxLength={500}
                                      value={item.note}
                                      onChange={(event) => changeReference(key, { note: event.target.value })}
                                    />
                                  </article>
                                )
                              })}
                            </div>
                          )}
                          <div className="configurator-reference-list">
                            <h4>Просмотренное</h4>
                            {isLoading && <p role="status">Загружаем библиотеку…</p>}
                            {!isLoading && referenceResults.length === 0 && (
                              <p className="configurator-search-hint">Среди просмотренного ничего не найдено.</p>
                            )}
                            {referenceResults.slice(0, referenceVisibleCount).map((movie) => {
                              const { mediaType, tmdbId } = movie
                              const identity = mediaType && tmdbId && tmdbId > 0 ? { mediaType, tmdbId } : null
                              const key = identity && referenceKey(identity)
                              const selected = key && referenceSelections.some((item) => referenceKey(item) === key)
                              return (
                                <div className="configurator-reference-row" key={movie.id}>
                                  <ReferenceMovieInfo movie={movie} />
                                  {identity ? (
                                    <button
                                      type="button"
                                      className="configurator-secondary"
                                      aria-pressed={Boolean(selected)}
                                      aria-label={(selected ? 'Снять выбор: ' : 'Добавить: ') + movie.title}
                                      onClick={() => setReferenceSelections((current) => current.some((item) => referenceKey(item) === key)
                                        ? current.filter(item => referenceKey(item) !== key)
                                        : [...current, { ...identity, movie, relation: 'similar', note: '' }])}
                                    >
                                      {selected ? 'Снять выбор' : 'Добавить'}
                                    </button>
                                  ) : <small>Тип или ID TMDB неизвестен</small>}
                                </div>
                              )
                            })}
                            {referenceResults.length > referenceVisibleCount && (
                              <button type="button" className="configurator-secondary"
                                onClick={() => setReferenceVisibleCount((visible) => visible + referencePageSize)}>
                                Показать ещё
                              </button>
                            )}
                          </div>
                        </div>
                          </PreferencePicker>}
                        </>

                        <>
                          <button type="button" className="configurator-secondary" onClick={() => openPreferencePicker('categories')}>Категории</button>
                          {categorySelections.length > 0 && <div className="configurator-picker-chips">
                            {categorySelections.map(key => (
                              <button type="button" className="configurator-secondary" key={key}
                                aria-label={`Снять категорию: ${categoryNames[key]}`}
                                onClick={() => setCategorySelections(current => current.filter(value => value !== key))}
                              >{categoryNames[key]} ×</button>
                            ))}
                          </div>}
                          {preferencePicker === 'categories' && <PreferencePicker title="Категории" close={() => setPreferencePicker(null)}>
                            <input type="search" aria-label="Найти категорию" value={pickerSearch} onChange={event => setPickerSearch(event.target.value)} />
                            <div className="configurator-picker-options">
                              {(Object.keys(categoryNames) as RecommendationCategory[])
                                .filter(key => matchesFilterSearch(pickerNeedle, [categoryNames[key]])).map(key => (
                                  <button type="button" className="configurator-secondary" key={key} aria-pressed={categorySelections.includes(key)}
                                    onClick={() => setCategorySelections(current => current.includes(key)
                                      ? current.filter(value => value !== key) : [...current, key])}
                                  >{categoryNames[key]}</button>
                                ))}
                            </div>
                            {!Object.values(categoryNames).some(name => matchesFilterSearch(pickerNeedle, [name])) && <p>Категории не найдены.</p>}
                            {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                          </PreferencePicker>}

                          <button type="button" className="configurator-secondary" onClick={() => openPreferencePicker('genres')}>Жанры</button>
                          {Object.keys(genreSelections).length > 0 && <div className="configurator-picker-chips">
                            {activeGenres.map(({ id, name, state }) => (
                              <button type="button" className="configurator-secondary" key={id} data-state={state.id}
                                aria-label={`Снять жанр: ${name}, ${state.label}`} onClick={() => setGenreState(id, 'ignore')}
                              >{name} · {state.label} ×</button>
                            ))}
                            {hiddenGenreIds.map(id => <button type="button" className="configurator-secondary" key={id}
                              onClick={() => setGenreState(id, 'ignore')}>Снять неизвестный жанр {id}</button>)}
                          </div>}
                          {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                          {preferencePicker === 'genres' && <PreferencePicker title="Жанры" close={() => setPreferencePicker(null)}>
                            <div className="configurator-genre-toolbar">
                              <select aria-label="Фильтр жанров по типу" value={genrePickerType}
                                onChange={event => setGenrePickerType(event.target.value as typeof genrePickerType)}>
                                <option value="">Все категории</option><option value="movie">Фильмы</option><option value="tv">Сериалы</option>
                              </select>
                              <button type="button" className="configurator-secondary" disabled={Object.keys(genreSelections).length === 0}
                                onClick={() => setGenreSelections({})}>Сбросить жанры</button>
                            </div>
                            <input type="search" aria-label="Найти жанр" value={pickerSearch} onChange={event => setPickerSearch(event.target.value)} />
                            {activeGenres.length > 0 && <p>Выбрано: {activeGenres.map(({ name, state }) => `${name} (${state.label})`).join(', ')}</p>}
                            {genreConflict && <p className="configurator-error" role="alert">{genreConflict}</p>}
                            {genreLoadError && <>
                              <p className="configurator-error" role="alert">{genreLoadError}</p>
                              <button type="button" className="configurator-secondary" onClick={() => {
                                setGenreLoadError('')
                                setGenreLoadAttempt(attempt => attempt + 1)
                              }}>Повторить загрузку</button>
                            </>}
                            {!genreDictionary && !genreLoadError && <p role="status">Загружаем жанры TMDB…</p>}
                            {genreDictionary && visibleRecommendationGenres.length === 0 && <p>Жанры не найдены.</p>}
                            <div className="configurator-genre-grid">
                              {visibleRecommendationGenres.map(genre => {
                                const state = genreStates.find(item => item.id === genreSelections[genre.id]) ?? genreStates[0]
                                const type = genre.types.map(value => value === 'movie' ? 'фильмы' : 'сериалы').join(', ')
                                return <div className="configurator-genre-item" key={genre.id}>
                                  <button type="button" data-state={state.id} aria-label={`${genre.name}, ${type}, ${state.label}`}
                                    onClick={() => setGenreState(genre.id, genreCycle[state.id])}>
                                    <strong>{genre.name}</strong><small>{type}</small><span>{state.label}</span>
                                  </button>
                                  <button type="button" className="configurator-genre-require" aria-label={`Обязательный жанр: ${genre.name}, ${type}`}
                                    aria-pressed={state.id === 'require'} onClick={() => setGenreState(genre.id, state.id === 'require' ? 'ignore' : 'require')}>
                                    Обязательно
                                  </button>
                                </div>
                              })}
                            </div>
                          </PreferencePicker>}

                          <button type="button" className="configurator-secondary" onClick={() => openPreferencePicker('subgenres')}>Поджанры</button>
                          {subgenres.length > 0 && <div className="configurator-picker-chips">
                            {subgenres.map(label => <button key={label} type="button" className="configurator-secondary"
                              aria-label={`Снять поджанр: ${label}`} onClick={() => setSubgenres(current => current.filter(value => value !== label))}
                            >{label} ×</button>)}
                          </div>}
                          {preferencePicker === 'subgenres' && <PreferencePicker title="Поджанры" close={() => setPreferencePicker(null)}>
                            <p>Укажите поджанр своими словами. Это пожелание к подбору.</p>
                            <form className="configurator-genre-toolbar" onSubmit={event => {
                              event.preventDefault()
                              const label = pickerSearch.trim()
                              if (!label || subgenres.length >= 12 || subgenres.some(value => normalizeFilterSearch(value) === pickerNeedle)) return
                              setSubgenres(current => [...current, label])
                              setPickerSearch('')
                            }}>
                              <input type="search" aria-label="Найти или добавить поджанр" value={pickerSearch} maxLength={80}
                                onChange={event => setPickerSearch(event.target.value)} />
                              <button className="configurator-secondary" type="submit"
                                disabled={!pickerNeedle || subgenres.length >= 12 || subgenres.some(value => normalizeFilterSearch(value) === pickerNeedle)}
                              >Добавить</button>
                            </form>
                            <div className="configurator-picker-chips">
                              {subgenres.filter(label => matchesFilterSearch(pickerNeedle, [label])).map(label => (
                                <button type="button" className="configurator-secondary" key={label}
                                  aria-label={`Снять поджанр: ${label}`} onClick={() => setSubgenres(current => current.filter(value => value !== label))}
                                >{label} ×</button>
                              ))}
                            </div>
                          </PreferencePicker>}
                        </>

                        <div className="configurator-constraint-step">

                          <details className="configurator-mood-details">
                            <summary>Дополнительные предпочтения</summary>
                          {constraintTags ? (
                            <RecommendationTagPicker
                              dictionary={{
                                groups: Object.fromEntries(Object.entries(constraintTags.groups).filter(([id]) => !moodTagGroups.has(id))),
                                tags: constraintTags.tags.filter(tag => !moodTagGroups.has(tag.group)),
                              }}
                              selected={constraints.tagIds} toggle={toggleConstraintTag}
                            />
                          ) : constraintTagError ? (
                            <div className="configurator-constraint-status">
                              <p className="configurator-error" role="alert">{constraintTagError}</p>
                              <button type="button" className="configurator-secondary" onClick={() => {
                                setConstraintTagError('')
                                setConstraintTagAttempt(attempt => attempt + 1)
                              }}>Повторить загрузку тегов</button>
                            </div>
                          ) : <p role="status">Загружаем теги ограничений…</p>}
                          <label className="configurator-wish">
                            <span>Дополнительное уточнение</span>
                            <textarea
                              rows={3} maxLength={1000} value={configuratorConstraints.note}
                              onChange={event => {
                                const note = event.target.value
                                setConfiguratorConstraints(current => ({ ...current, note }))
                              }}
                            />
                          </label>
                          </details>
                          <details className="configurator-formal-constraints">
                            <summary>Дополнительные ограничения</summary>
                            <div className="configurator-constraints">
                              {([
                                ['yearFrom', 'Год выпуска от'],
                                ['yearTo', 'Год выпуска до'],
                              ] as const).map(([field, label]) => (
                                <label key={field}>
                                  <span>{label}</span>
                                  <input
                                    type="number" min="1888" max="2200" step="1"
                                    value={configuratorConstraints[field]}
                                    aria-invalid={Boolean(yearError)}
                                    onChange={event => setConfiguratorConstraints(current => ({ ...current, [field]: event.target.value }))}
                                  />
                                </label>
                              ))}
                              {constraintPickers ? (
                                <>
                                  <ConstraintMenu
                                    label="Страна производства" options={constraintPickers.countries}
                                    value={country} change={value => setConfiguratorConstraints(current => ({ ...current, country: value }))}
                                  />
                                  <ConstraintMenu
                                    label="Оригинальный язык" options={constraintPickers.languages}
                                    value={originalLanguage} change={value => setConfiguratorConstraints(current => ({ ...current, originalLanguage: value }))}
                                  />
                                  <ConstraintMenu
                                    label="Возрастной рейтинг" options={visibleAgeRatings ?? []}
                                    value={ageRating ? ageRating.country + ':' + ageRating.rating : null}
                                    change={value => {
                                      const option = constraintPickers.ageRatings.find(item => item.id === value)
                                      setConfiguratorConstraints(current => ({
                                        ...current, ageRating: option ? { country: option.country, rating: option.rating } : null,
                                      }))
                                    }}
                                  />
                                </>
                              ) : (
                                <div className="configurator-constraint-status">
                                  {constraintLoadError ? (
                                    <>
                                      <p className="configurator-error" role="alert">{constraintLoadError}</p>
                                      <button className="configurator-secondary" type="button" onClick={() => {
                                        setConstraintLoadError('')
                                        setConstraintLoadAttempt(attempt => attempt + 1)
                                      }}>Повторить загрузку</button>
                                    </>
                                  ) : <p role="status">Загружаем страны, языки и возрастные рейтинги TMDB…</p>}
                                </div>
                              )}
                              <div className="configurator-constraint-toggles">
                                <label className="configurator-constraint-toggle">
                                  <input
                                    type="checkbox" role="switch" checked={minTmdbRating !== null}
                                    onChange={event => {
                                      const enabled = event.target.checked
                                      setConfiguratorConstraints(current => ({ ...current, minTmdbRating: enabled ? 6 : null }))
                                    }}
                                  />
                                  Минимальный рейтинг TMDB
                                </label>
                                {minTmdbRating !== null && (
                                  <label>
                                    <span>Рейтинг TMDB от {minTmdbRating.toLocaleString('ru-RU')}</span>
                                    <input
                                      type="range" min="0" max="10" step="0.5" value={minTmdbRating}
                                      aria-label="Значение минимального рейтинга TMDB"
                                      onChange={event => {
                                        const rating = Number(event.target.value)
                                        setConfiguratorConstraints(current => ({ ...current, minTmdbRating: rating }))
                                      }}
                                    />
                                  </label>
                                )}
                              </div>
                            </div>
                          </details>
                          {constraintError && <p className="configurator-error" role="alert">{constraintError}</p>}
                        </div>

                      </RecommendationPresets>
                  )}
                </div>
                <div className="configurator-actions">
                  <label className="recommendation-count">
                    <span>Количество рекомендаций</span>
                    <select value={recommendationCount} onChange={event => setRecommendationCount(Number(event.target.value))}>
                      {[3, 5, 10].map(count => <option key={count} value={count}>{count}</option>)}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="configurator-primary"
                    disabled={!canSubmitRecommendation}
                    onClick={() => void submitRecommendationRequest()}
                  >
                    Подобрать кино
                  </button>
                </div>
              </section>
            )}
          </section>
        </div>
      )}

      {selectedMovie && (
        <MovieDetailCard
          profile="catalog"
          hidden={personOpen}
          movie={selectedMovie}
          config={{
            availabilityLabel: selectedMovie.id > 0
              ? availabilityLabels[catalogAvailability(selectedMovie.availability)]
              : null,
            showPersonalImpressions: selectedMovie.inLibrary,
          }}
          actions={{
            onClose: closeMovie,
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
            onOpenPerson: openPerson,
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
          closeButtonRef={movieCloseButtonRef}
          {...getDownloadState(selectedMovieTmdbId, selectedMovie.availability)}
          editor={{
            isMovieEditing,
            draftPersonalRating,
            draftTagCodes,
            draftComment,
            tasteTags,
            startMovieEditing,
            cancelMovieEditing,
            saveMovieEditing,
            setDraftPersonalRating,
            toggleTasteTag,
            setDraftComment,
          }}
        />
      )}

      {selectedPerson && (
        <div
          className="person-modal-overlay"
          hidden={filmographyDetailOpen}
          onClick={closePerson}
        >
          <div
            className="person-modal"
            ref={personDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={
              selectedPerson.creditType === 'director'
                ? `Карточка режиссёра ${selectedPerson.displayName}`
                : `Карточка актёра ${selectedPerson.displayName}`
            }
            onClick={(event) => event.stopPropagation()}
          >
            <button
              ref={personCloseButtonRef}
              className="movie-modal-close"
              onClick={closePerson}
              aria-label="Закрыть карточку"
            >
              ×
            </button>

            {isPersonLoading && (
              <p className="person-modal-message">Загружаем карточку…</p>
            )}

            {personError && !personDetails?.filmographyUnavailable && (
              <p className="person-modal-message person-modal-error">
                {personError}
                {selectedPerson.personId !== null && (
                  <button type="button" className="catalog-reset" onClick={retryPerson}>Повторить</button>
                )}
              </p>
            )}

            {personDetails && (
              <>
                <div className="person-modal-hero">
                  {personDetails.profileUrl ? (
                    <button
                      type="button"
                      className="image-zoom-button"
                      onClick={() =>
                        setEnlargedImage({
                          src: personDetails.profileUrl as string,
                          alt: personDetails.displayName,
                        })
                      }
                      aria-label={`Увеличить фото ${personDetails.displayName}`}
                    >
                      <img
                        className="person-profile-photo"
                        src={personDetails.profileUrl}
                        alt={personDetails.displayName}
                      />
                    </button>
                  ) : (
                    <div className="person-profile-photo person-photo-fallback">
                      Фото отсутствует
                    </div>
                  )}

                  <div className="person-modal-summary">
                    <h2>{personDetails.displayName}</h2>
                    {personDetails.displayName !== personDetails.name && (
                      <p className="person-original-name">{personDetails.name}</p>
                    )}
                    {personDetails.knownForDepartment && (
                      <p>{personDepartmentNames[personDetails.knownForDepartment] ?? personDetails.knownForDepartment}</p>
                    )}
                    {personDetails.birthday && (
                      <p>
                        {personDetails.deathday
                          ? `${formatPersonDate(personDetails.birthday)} — ${formatPersonDate(personDetails.deathday)}`
                          : formatPersonBirth(personDetails.birthday)}
                      </p>
                    )}
                    {!personDetails.birthday && personDetails.deathday && (
                      <p>{formatPersonDate(personDetails.deathday)}</p>
                    )}
                    {personDetails.placeOfBirth && <p>{personDetails.placeOfBirth}</p>}
                    {personDetails.biography && (
                      <div className="person-biography">
                        <p className={!biographyExpanded && longBiography ? 'person-biography-clamped' : undefined}>
                          {personDetails.biography}
                        </p>
                        {longBiography && (
                          <button type="button" className="catalog-reset" aria-expanded={biographyExpanded}
                            onClick={() => setBiographyExpanded(expanded => !expanded)}>
                            {biographyExpanded ? 'Свернуть' : 'Читать биографию полностью'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <section className="person-modal-section">
                  <h3>Фильмография</h3>
                  {personDetails.filmographyUnavailable ? (
                    <div className="person-modal-error" role="status">
                      Не удалось загрузить фильмографию.
                      <button type="button" className="catalog-reset" disabled={isPersonLoading} onClick={retryPerson}>
                        Повторить
                      </button>
                    </div>
                  ) : (
                    <PersonFilmography
                      key={personDetails.id}
                      items={personDetails.filmography}
                      onEnterRow={hoverFilmographyItem}
                      onLeaveRow={scheduleFilmographyPreviewClose}
                      onOpenPreview={openFilmographyPreview}
                      previewKey={filmographyPreview ? `${previewMediaType}:${previewWorkId}` : undefined}
                      onOpenRow={openFilmographyDetail}
                    />
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      )}

      {filmographyDetail && (
        <MovieDetailCard
          profile="filmography"
          work={filmographyDetail.work}
          detailsUnavailable={filmographyDetail.detailsUnavailable}
          closeButtonRef={filmographyCloseButtonRef}
          {...getFilmographyDownloadState(filmographyDetail.work)}
          actions={{
            onClose: () => setFilmographyDetail(null),
            onEnlargePoster: (src, alt) => setEnlargedImage({ src, alt }),
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
        />
      )}

      {!filmographyDetailOpen && filmographyPreview && (
        <MoviePreview
          key={`${previewMediaType}:${previewWorkId}`}
          movie={filmographyPreview.work}
          anchor={filmographyPreview.anchor}
          manual={filmographyPreview.manual}
          documentary={filmographyPreview.documentary}
          {...getFilmographyDownloadState(filmographyPreview.work)}
          actions={{
            onClose: closeFilmographyPreview,
            onPointerEnter: clearPreviewTimer,
            onPointerLeave: scheduleFilmographyPreviewClose,
            onRequestDownload: submitDownloadRequest,
            onDownloadReview: submitDownloadReview,
          }}
        />
      )}

      {connectionDialog === 'telegram' && <TelegramDialog onClose={closeConnectionDialog} />}
      {connectionDialog === 'api' && <ExternalAPIDialog onClose={closeConnectionDialog} />}

      {enlargedImage && (
        <div
          className="image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`Увеличенное изображение: ${enlargedImage.alt}`}
          onClick={() => setEnlargedImage(null)}
        >
          <button
            type="button"
            className="image-lightbox-close"
            onClick={() => setEnlargedImage(null)}
            aria-label="Закрыть увеличенное изображение"
          >
            ×
          </button>
          <img
            src={enlargedImage.src}
            alt={enlargedImage.alt}
            onClick={(event) => event.stopPropagation()}
          />
        </div>
      )}
    </div>
  )
}

export default App
