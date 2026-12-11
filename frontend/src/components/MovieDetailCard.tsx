import type { Ref } from 'react'
import type { DownloadReviewDecision, DownloadReviewItem, MovieView, TasteTagDefinition } from '../data/movieApi'
import { DownloadReviewActions, type DownloadFeedback } from './DownloadReviewActions'
import type { MovieCredit } from '../data/movieCatalog'

import type { FilmographyWork } from '../data/personApi'

interface PersonalEditor {
  isMovieEditing: boolean
  draftPersonalRating: number | null
  draftTagCodes: string[]
  draftComment: string
  tasteTags: TasteTagDefinition[]
  startMovieEditing: () => void
  cancelMovieEditing: () => void
  saveMovieEditing: () => void
  setDraftPersonalRating: (rating: number | null) => void
  toggleTasteTag: (tag: TasteTagDefinition) => void
  setDraftComment: (comment: string) => void
}

interface CommonProps {
  actions: {
    onClose: () => void
    onEnlargePoster: (src: string, alt: string) => void
    onRequestDownload: (tmdbId: number) => void
    onDownloadReview: (attempt: DownloadReviewItem, decision: DownloadReviewDecision) => void
  }
  closeButtonRef: Ref<HTMLButtonElement>
  requestDownload: 'enabled' | 'disabled' | 'hidden'
  downloadPending: boolean
  downloadRequested: boolean
  downloadResult?: DownloadFeedback
}

type MovieDetailCardProps = CommonProps & ({
  profile: 'catalog'
  movie: MovieView
  hidden: boolean
  config: {
    availabilityLabel: string | null
    showPersonalImpressions: boolean
  }
  actions: CommonProps['actions'] & {
    onOpenPerson: (person: MovieCredit) => void
  }
  editor: PersonalEditor
} | {
  profile: 'filmography'
  work: FilmographyWork
  detailsUnavailable: boolean
})

export function MovieDetailCard(props: MovieDetailCardProps) {
  const { actions, closeButtonRef } = props
  const catalog = props.profile === 'catalog' ? props : null
  const work = props.profile === 'filmography' ? props.work : null
  const movie = props.profile === 'catalog' ? props.movie : {
    title: props.work.title,
    originalTitle: props.work.originalTitle,
    year: props.work.releaseYear,
    genres: props.work.genres,
    genre: '',
    rating: props.work.voteAverage,
    ratingSource: 'TMDB',
    poster: props.work.posterUrl,
    overview: props.work.overview,
  }
  const { poster } = movie
  const movieTmdbId = work?.tmdbMovieId ?? catalog?.movie.tmdbId ?? null
  const isSeries = (work?.mediaType ?? catalog?.movie.mediaType) === 'tv'
  const workLabel = isSeries ? 'сериале' : 'фильме'

  return (
    <div
      className="movie-modal-overlay"
      hidden={catalog?.hidden}
      onClick={actions.onClose}
    >
      <div
        className="movie-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Информация о ${workLabel} ${movie.title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          ref={closeButtonRef}
          className="movie-modal-close"
          onClick={actions.onClose}
          aria-label="Закрыть карточку"
        >
          ×
        </button>

        <div className="movie-modal-top">
          <div className="movie-modal-poster-wrap">
            {poster ? (
              <button
                type="button"
                className="image-zoom-button"
                onClick={() => actions.onEnlargePoster(poster, movie.title)}
                aria-label={`Увеличить постер фильма ${movie.title}`}
              >
                <img
                  className="movie-modal-poster"
                  src={poster}
                  alt={movie.title}
                />
              </button>
            ) : (
              <div className="movie-modal-poster movie-modal-poster-fallback">
                Постер отсутствует
              </div>
            )}
          </div>

          <div className="movie-modal-summary">
            <div className="eyebrow">
              {isSeries ? 'ИНФОРМАЦИЯ О СЕРИАЛЕ' : 'ИНФОРМАЦИЯ О ФИЛЬМЕ'}
            </div>

            <h2>{movie.title}</h2>

            {movie.originalTitle && (
              <p className="movie-original-title">
                {movie.originalTitle}
              </p>
            )}

            <div className="movie-modal-meta">
              <span>{movie.year ?? 'Год неизвестен'}</span>
              {(movie.genres.length > 0 || movie.genre) && (
                <>
                  <span className="meta-separator">•</span>
                  <span>{movie.genres.length > 0 ? movie.genres.join(', ') : movie.genre}</span>
                </>
              )}
            </div>

            {movie.rating !== null && (
              <div className="movie-modal-rating">
                <span className="movie-modal-rating-star">★</span>
                <strong>{movie.rating.toFixed(1)}</strong>
                <small>{movie.ratingSource}</small>
              </div>
            )}

            {catalog && (
              <div className="movie-modal-statuses">
                {catalog.config.availabilityLabel !== null && (
                  <div
                    className={`movie-modal-status status-${catalog.movie.availability}`}
                  >
                    <span className="availability-dot" />
                    {catalog.config.availabilityLabel}
                  </div>
                )}

                {catalog.movie.inLibrary && (
                  <span className="modal-flag watched-flag">
                    {catalog.movie.watched ? 'Посмотрел' : 'Хочу посмотреть'}
                  </span>
                )}

                {catalog.movie.inLibrary && (
                  <span className="modal-flag">
                    {catalog.movie.hasPersonalMarks ? 'Отметки есть' : 'Нет отметок'}
                  </span>
                )}

                {catalog.movie.isNew && (
                  <span className="modal-flag new-flag">
                    NEW
                  </span>
                )}
              </div>
            )}
            {!isSeries && movieTmdbId === null && catalog?.movie.availability !== 'available' && (
              <div className="movie-modal-download">Загрузка недоступна. У фильма нет идентификатора TMDB.</div>
            )}
            {props.requestDownload !== 'hidden' && movieTmdbId !== null && (
              <div className="movie-modal-download">
                {props.downloadResult?.review ? (
                  <DownloadReviewActions attempt={props.downloadResult.review}
                    disabled={props.requestDownload !== 'enabled'} onReview={actions.onDownloadReview} />
                ) : !props.downloadRequested && <button
                  type="button"
                  className="movie-download-button"
                  disabled={props.requestDownload !== 'enabled'}
                  onClick={() => actions.onRequestDownload(movieTmdbId)}
                >
                  {props.downloadPending
                    ? 'Отправляем…'
                    : catalog?.movie.availability === 'interrupted' ? 'Повторить заявку' : 'Запросить загрузку'}
                </button>}
                {props.downloadRequested && !props.downloadResult?.review && props.downloadResult?.error !== null
                  && <span role="status">Заявка уже оформлена.</span>}
                {props.requestDownload === 'disabled' && (!props.downloadRequested || props.downloadResult?.review)
                  && (!props.downloadPending || props.downloadResult?.review) && (
                  <span role="status">
                    {props.downloadPending ? 'Обрабатываем заявку…' : 'Дождитесь завершения заявки на другой фильм.'}
                  </span>
                )}
                {props.downloadResult?.error && (
                  <span className="movie-download-error" role="alert">
                    {props.downloadResult.error}
                  </span>
                )}
                {props.downloadResult?.error === null && (
                  <span role="status">
                    {props.downloadResult.confirmedManually ? 'Заявка отмечена как отправленная.' : 'Запрос отправлен в Telegram.'}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="movie-modal-body">
          <section className="movie-modal-section movie-description">
            <h3>О {workLabel}</h3>
            <p>
              {movie.overview || 'Описание пока отсутствует.'}
            </p>
            {props.profile === 'filmography' && props.detailsUnavailable && (
              <p role="status">Не удалось загрузить дополнительные сведения.</p>
            )}
          </section>

          {catalog && (
            <div className="movie-modal-people">
              <section className="movie-modal-section">
                <h3>Режиссёр</h3>

                {catalog.movie.director ? (
                  <button
                    type="button"
                    className="movie-person-link"
                    onClick={() => {
                        if (catalog.movie.director) catalog.actions.onOpenPerson(catalog.movie.director)
                      }}
                  >
                    {catalog.movie.director.displayName}
                  </button>
                ) : (
                  <p>Информация о режиссёре отсутствует.</p>
                )}
              </section>

              <section className="movie-modal-section">
                <h3>В ролях</h3>

                {catalog.movie.actors.length > 0 ? (
                  <div className="movie-people-list">
                    {catalog.movie.actors.map((actor) => (
                      <button
                        type="button"
                        className="movie-person-link"
                        key={actor.id}
                        onClick={() => catalog.actions.onOpenPerson(actor)}
                      >
                        {actor.displayName}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p>Информация об актёрах отсутствует.</p>
                )}
              </section>
            </div>
          )}

          {catalog?.config.showPersonalImpressions && (
            <PersonalImpressions movie={catalog.movie} editor={catalog.editor} />
          )}
        </div>
      </div>
    </div>
  )
}

function PersonalImpressions({ movie, editor }: { movie: MovieView; editor: PersonalEditor }) {
  const {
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
  } = editor

  return (
    <section className="movie-modal-section personal-section">
      <div className="personal-section-header">
        <h3>Мои впечатления</h3>
        {!isMovieEditing && (
          <button type="button" onClick={startMovieEditing}>
            Редактировать
          </button>
        )}
      </div>

      {!isMovieEditing ? (
        <div className="personal-view">
          <div className="personal-rating-block">
            <span>Моя оценка</span>
            <div
              className="star-rating star-rating-static"
              aria-label={
                movie.personalRating === null
                  ? 'Без оценки'
                  : `${movie.personalRating} из 5`
              }
            >
              {[1, 2, 3, 4, 5].map((rating) => (
                <span
                  className={
                    movie.personalRating !== null &&
                    rating <= movie.personalRating
                      ? 'star is-active'
                      : 'star'
                  }
                  aria-hidden="true"
                  key={rating}
                >
                  ★
                </span>
              ))}
            </div>
          </div>

          <div className="taste-feedback-header">
            <span>Теги впечатлений</span>
          </div>
          {movie.feedbackTags.length > 0 ? (
            <div className="movie-detail-tags">
              {movie.feedbackTags.map((tag) => (
                <span className="movie-detail-tag" key={tag}>{tag}</span>
              ))}
            </div>
          ) : (
            <p>Впечатления пока не добавлены.</p>
          )}

          <div className="movie-comment">
            <span>Мой комментарий</span>
            <p>{movie.comment || 'Комментарий пока не добавлен.'}</p>
          </div>
        </div>
      ) : (
        <div className="taste-tag-editor">
          <div className="rating-editor">
            <span>Моя оценка</span>
            <div className="star-rating" role="group" aria-label="Моя оценка">
              {[1, 2, 3, 4, 5].map((rating) => (
                <button
                  type="button"
                  className={
                    draftPersonalRating !== null && rating <= draftPersonalRating
                      ? 'star is-active'
                      : 'star'
                  }
                  aria-label={`Поставить ${rating} из 5`}
                  aria-pressed={draftPersonalRating === rating}
                  key={rating}
                  onClick={() => setDraftPersonalRating(rating)}
                >
                  ★
                </button>
              ))}
            </div>
            {draftPersonalRating !== null && (
              <button
                type="button"
                className="rating-clear"
                onClick={() => setDraftPersonalRating(null)}
              >
                Сбросить оценку
              </button>
            )}
          </div>

          <p>
            Выберите несколько точных впечатлений — заполнять все группы
            необязательно.
          </p>

          {[
            ['viewing', 'Как смотрелось'],
            ['emotion', 'Что почувствовали'],
          ].map(([category, title]) => (
            <div className="taste-tag-group" key={category}>
              <h4>{title}</h4>
              <div className="taste-tag-options">
                {tasteTags
                  .filter((tag) => tag.category === category)
                  .map((tag) => (
                    <button
                      type="button"
                      className={
                        draftTagCodes.includes(tag.code)
                          ? 'taste-tag-option is-selected'
                          : 'taste-tag-option'
                      }
                      aria-pressed={draftTagCodes.includes(tag.code)}
                      key={tag.code}
                      onClick={() => toggleTasteTag(tag)}
                    >
                      {tag.label}
                    </button>
                  ))}
              </div>
            </div>
          ))}

          <details className="taste-aspects">
            <summary>Что именно понравилось или не понравилось?</summary>
            {[
              ['strength', 'Понравилось'],
              ['weakness', 'Не понравилось'],
            ].map(([category, title]) => (
              <div className="taste-tag-group" key={category}>
                <h4>{title}</h4>
                <div className="taste-tag-options">
                  {tasteTags
                    .filter((tag) => tag.category === category)
                    .map((tag) => (
                      <button
                        type="button"
                        className={
                          draftTagCodes.includes(tag.code)
                            ? 'taste-tag-option is-selected'
                            : 'taste-tag-option'
                        }
                        aria-pressed={draftTagCodes.includes(tag.code)}
                        key={tag.code}
                        onClick={() => toggleTasteTag(tag)}
                      >
                        {tag.label.split(' — ')[0]}
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </details>

          <div className="taste-tag-group">
            <h4>Итог</h4>
            <div className="taste-tag-options">
              {tasteTags
                .filter((tag) => tag.category === 'outcome')
                .map((tag) => (
                  <button
                    type="button"
                    className={
                      draftTagCodes.includes(tag.code)
                        ? 'taste-tag-option is-selected'
                        : 'taste-tag-option'
                    }
                    aria-pressed={draftTagCodes.includes(tag.code)}
                    key={tag.code}
                    onClick={() => toggleTasteTag(tag)}
                  >
                    {tag.label}
                  </button>
                ))}
            </div>
          </div>

          <label className="comment-editor">
            <span>Мой комментарий</span>
            <textarea
              value={draftComment}
              maxLength={4000}
              rows={5}
              onChange={(event) => setDraftComment(event.target.value)}
              placeholder="Что хочется запомнить об этом фильме?"
            />
          </label>

          <div className="taste-tag-editor-actions">
            <button
              type="button"
              className="taste-tag-save"
              onClick={saveMovieEditing}
            >
              Сохранить
            </button>
            <button
              type="button"
              onClick={cancelMovieEditing}
            >
              Отмена
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
