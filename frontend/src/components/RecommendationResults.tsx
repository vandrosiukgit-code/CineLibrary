import { useRef, useState } from 'react'
import {
  DownloadDeliveryError, hasBlockingDownloadRequest, requestMoviesByTmdb, reviewDownload,
  type DownloadReviewDecision, type DownloadReviewItem, type MovieView,
} from '../data/movieApi'
import type { RecommendationResponse, TemporaryRecommendation } from '../data/recommendationApi'
import { DownloadReviewActions } from './DownloadReviewActions'
import { PosterButton, type ImagePreview } from './Poster'

const MAX_DOWNLOAD_SELECTION = 5

interface Props {
  result: RecommendationResponse
  requestedCount: number
  knownMovies: MovieView[]
  activeDownloadIds: ReadonlySet<number>
  onDownloadsConfirmed: (ids: number[]) => void
  onEnlargePoster: (image: ImagePreview) => void
  onBack: () => void
}

function FitBreakdown({ recommendation }: { recommendation: TemporaryRecommendation }) {
  const { breakdown, suggestion } = recommendation
  return (
    <div className="recommendation-fit">
      <h4>Почему подходит</h4>
      {breakdown ? (
        <>
          <dl className="recommendation-fit-rows">
            {breakdown.matches.map(({ label, score, detail }, index) => {
              const band = score === null ? 'unknown' : score >= 70 ? 'high' : score >= 40 ? 'medium' : 'low'
              const verdict = { unknown: 'Нет данных', high: 'Высокое', medium: 'Частичное', low: 'Слабое' }[band]
              return (
                <div className="recommendation-fit-row" key={`${label}-${index}`}>
                  <dt>{label}</dt>
                  <dd>
                    <div className={`recommendation-fit-track is-${band}`} aria-hidden="true">
                      {score !== null && <span style={{ width: `${score}%` }} />}
                    </div>
                    <span className="recommendation-fit-value">
                      {score === null ? verdict : `${score} из 100 · ${verdict}`}
                    </span>
                    {detail && <p>{detail}</p>}
                  </dd>
                </div>
              )
            })}
          </dl>
          <div className="recommendation-fit-total">
            <strong>
              {breakdown.chefPick ? 'По пожеланиям' : 'Итог'} · {suggestion.relevance} из 100
            </strong>
            {breakdown.wishScore !== null && breakdown.referenceScore !== null && (
              <span>
                Пожелания {breakdown.wishScore} × 60% · Ориентиры {breakdown.referenceScore} × 40%
              </span>
            )}
            {!!breakdown.preferredGenreBonus && <span>Желательные жанры +{breakdown.preferredGenreBonus}</span>}
            {breakdown.summary && <p>{breakdown.summary}</p>}
          </div>
        </>
      ) : (
        <>
          <p>{recommendation.scoreExplanation || suggestion.reason}</p>
          <strong>Итог · {suggestion.relevance} из 100</strong>
        </>
      )}
    </div>
  )
}

export function RecommendationResults({ result, requestedCount, knownMovies, activeDownloadIds, onDownloadsConfirmed, onEnlargePoster, onBack }: Props) {
  const [selected, setSelected] = useState<number[]>([])
  const [isSending, setIsSending] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [reviews, setReviews] = useState<DownloadReviewItem[]>([])
  const sending = useRef(false)
  const ranked = result.movies.filter((item) => !item.breakdown?.chefPick)
  const chefPicks = result.movies.filter((item) => item.breakdown?.chefPick)

  const requestId = (item: TemporaryRecommendation) =>
    item.tmdbId ?? item.movie?.tmdbId ?? knownMovies.find((movie) => movie.id === item.existingMovieId)?.tmdbId

  const downloadUnavailableReason = (item: TemporaryRecommendation) => {
    const availability = knownMovies.find((movie) => movie.id === item.existingMovieId)?.availability ?? item.availability
    if (availability === 'available') return 'Фильм уже на диске.'
    const tmdbId = requestId(item)
    if (tmdbId == null) return 'У фильма нет идентификатора TMDB.'
    if (hasBlockingDownloadRequest(activeDownloadIds, tmdbId, availability)) return 'Заявка уже оформлена.'
    if (item.status !== 'draft_ready' && item.status !== 'already_exists') {
      return 'Подготовка карточки фильма не завершена.'
    }
    return item.canRequestDownload === false ? 'Для этого фильма загрузка недоступна.' : null
  }

  const canRequest = (item: TemporaryRecommendation) => item.mediaType !== 'tv' && downloadUnavailableReason(item) === null
  const requestableIds = new Set(result.movies.filter(canRequest).map(requestId))
  const selectedIds = selected.filter((id) => requestableIds.has(id))
  const selectionNeedsReview = selectedIds.some((id) => reviews.some(({ tmdbMovieId }) => tmdbMovieId === id))

  const send = async (ids: number[]) => {
    if (sending.current || selectionNeedsReview || !ids.length || ids.length > MAX_DOWNLOAD_SELECTION) return
    sending.current = true
    setIsSending(true)
    setNotice('')
    setError('')
    try {
      const confirmed = await requestMoviesByTmdb(ids, { preferPosters: true })
      const delivered = confirmed.map(({ downloadRequest }) => downloadRequest.tmdbMovieId)
      onDownloadsConfirmed(delivered)
      setSelected((current) => current.filter((id) => !delivered.includes(id)))
      setNotice(delivered.length === 1 ? 'Заявка оформлена.' : `Оформлено заявок: ${delivered.length}.`)
    } catch (cause) {
      if (cause instanceof DownloadDeliveryError) {
        const { deliveredTmdbIds: delivered, reviewRequired } = cause
        if (delivered.length > 0) onDownloadsConfirmed(delivered)
        setSelected((current) => current.filter((id) => !delivered.includes(id)))
        setReviews((current) => [...current.filter(({ tmdbMovieId }) => !ids.includes(tmdbMovieId)), ...reviewRequired])
      }
      setError(cause instanceof Error ? cause.message : 'Не удалось отправить заявку.')
    } finally {
      sending.current = false
      setIsSending(false)
    }
  }

  const resolveReview = async (attempt: DownloadReviewItem, decision: DownloadReviewDecision) => {
    if (sending.current) return
    sending.current = true
    setIsSending(true)
    setNotice('')
    setError('')
    try {
      const confirmed = await reviewDownload(attempt, decision, true)
      onDownloadsConfirmed([confirmed.downloadRequest.tmdbMovieId])
      setSelected((current) => current.filter((id) => id !== attempt.tmdbMovieId))
      setReviews((current) => current.filter((item) => item.tmdbMovieId !== attempt.tmdbMovieId))
      setNotice(decision === 'found' ? 'Заявка отмечена как отправленная.' : 'Заявка отправлена в Telegram.')
    } catch (cause) {
      setReviews((current) => [
        ...current.filter((item) => item.tmdbMovieId !== attempt.tmdbMovieId),
        ...(cause instanceof DownloadDeliveryError ? cause.reviewRequired : []),
      ])
      setError(cause instanceof DownloadDeliveryError ? cause.message : 'Не удалось обработать заявку. Попробуйте ещё раз.')
    } finally {
      sending.current = false
      setIsSending(false)
    }
  }

  const renderCard = (recommendation: TemporaryRecommendation) => {
    const localMovie = knownMovies.find((movie) => movie.id === recommendation.existingMovieId)
    const { suggestion, movie, work, id } = recommendation
    const poster = work?.posterUrl ?? movie?.posterUrl ?? localMovie?.poster
    const year = work ? work.releaseYear : movie?.releaseYear ?? localMovie?.year ?? suggestion.releaseYear
    const overview = work?.overview ?? movie?.overview ?? localMovie?.overview
    const genres = work?.genres ?? movie?.genres.map((genre) => genre.displayName) ?? localMovie?.genres ?? []
    const tmdbId = requestId(recommendation)
    const checked = tmdbId != null && selected.includes(tmdbId)
    const review = reviews.find((item) => item.tmdbMovieId === tmdbId)
    const unavailableReason = recommendation.mediaType === 'tv' ? null : downloadUnavailableReason(recommendation)
    return (
      <article key={id}>
        {poster ? <PosterButton src={poster} title={suggestion.title} context="recommendation"
          className="image-zoom-button temporary-poster-button" onEnlarge={onEnlargePoster} />
          : <div className="temporary-poster-fallback">Нет постера</div>}
        <div className="temporary-recommendation-body">
          <div className="temporary-recommendation-heading">
            <div>
              <h3>{suggestion.title}</h3>
              <p>{[recommendation.mediaType === 'tv' ? 'Сериал' : null, year || 'Год неизвестен', ...genres]
                .filter(Boolean).join(' · ')}</p>
            </div>
            {recommendation.mediaType !== 'tv' && tmdbId != null && unavailableReason === null && (
              <label className="recommendation-select-movie">
                <input
                  type="checkbox"
                  aria-label={`Выбрать ${suggestion.title}`}
                  checked={checked}
                  disabled={isSending || (!checked && selectedIds.length >= MAX_DOWNLOAD_SELECTION)}
                  onChange={(event) => {
                    const select = event.target.checked
                    setSelected((current) => {
                      if (!select) return current.filter((value) => value !== tmdbId)
                      const available = current.filter((id) => requestableIds.has(id))
                      if (available.length >= MAX_DOWNLOAD_SELECTION || available.includes(tmdbId)) return current
                      return [...available, tmdbId]
                    })
                  }}
                />
                Выбрать
              </label>
            )}
          </div>
          {unavailableReason && <p>{unavailableReason}</p>}
          {review && <DownloadReviewActions attempt={review} disabled={isSending} onReview={resolveReview} />}
          <FitBreakdown recommendation={recommendation} />
          {overview && <p>{overview}</p>}
          {recommendation.people.length > 0 && (
            <p className="temporary-people">{recommendation.people.slice(0, 8).map((person) => person.displayName).join(', ')}</p>
          )}
          {recommendation.issues.length > 0 && <p className="temporary-issues">{recommendation.issues.join(' ')}</p>}
        </div>
      </article>
    )
  }

  return (
    <div className="recommendation-result-layout">
      {result.movies.length < requestedCount && (
        <div role="status">
          <p>Подтверждено произведений: {result.movies.length} из {requestedCount}.</p>
          {!!result.shortfallReasons?.length && (
            <ul>{result.shortfallReasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
          )}
        </div>
      )}
      {ranked.length > 0 && (
        <section className="temporary-recommendations" aria-label="Основной рейтинг">
          {chefPicks.length > 0 && <h3>Основной рейтинг</h3>}
          {ranked.map(renderCard)}
        </section>
      )}
      {chefPicks.length > 0 && (
        <section className="temporary-recommendations recommendation-chef" aria-labelledby="chef-picks-title">
          <h3 id="chef-picks-title">Блюдо от шефа!</h3>
          <p>Подходят под запрос. Для сравнения с ориентирами не хватило данных.</p>
          {chefPicks.map(renderCard)}
        </section>
      )}
      {(notice || error || selectionNeedsReview) && (
        <div className="recommendation-download-feedback">
          {notice && <p role="status">{notice}</p>}
          {error && <p className="configurator-error" role="alert">{error}</p>}
          {selectionNeedsReview && !isSending && (
            <p role="status">Уточните результат предыдущей заявки или снимите выбор с этого фильма.</p>
          )}
        </div>
      )}
      <div className="configurator-actions">
        <button type="button" className="configurator-secondary" disabled={isSending} onClick={onBack}>
          Вернуться к сводке
        </button>
        {requestableIds.size > 0 && (
          <button type="button" className="configurator-primary"
            disabled={isSending || selectionNeedsReview || selectedIds.length === 0} onClick={() => void send(selectedIds)}>
            {isSending ? 'Отправляем…' : `Запросить загрузку · ${selectedIds.length} из ${MAX_DOWNLOAD_SELECTION}`}
          </button>
        )}
      </div>
    </div>
  )
}
