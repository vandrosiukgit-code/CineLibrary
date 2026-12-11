import type { DownloadReviewDecision, DownloadReviewItem } from '../data/movieApi'

export interface DownloadFeedback {
  error: string | null
  review?: DownloadReviewItem
  confirmedManually?: boolean
}

export function DownloadReviewActions({ attempt, disabled, onReview }: {
  attempt: DownloadReviewItem
  disabled: boolean
  onReview: (attempt: DownloadReviewItem, decision: DownloadReviewDecision) => void
}) {
  return (
    <div className="download-review-actions" role="group" aria-label={`Проверка заявки ${attempt.cl}`}>
      <code>{attempt.cl}</code>
      <button type="button" className="movie-download-button" disabled={disabled}
        onClick={() => onReview(attempt, 'found')}>
        Сообщение найдено
      </button>
      <button type="button" className="movie-download-button" disabled={disabled}
        onClick={() => {
          if (window.confirm(`Сообщения ${attempt.cl} нет в Telegram. Отправить заявку ещё раз?`)) {
            onReview(attempt, 'resend')
          }
        }}>
        Отправить ещё раз
      </button>
    </div>
  )
}
