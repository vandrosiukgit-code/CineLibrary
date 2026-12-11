import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  compareMovies, initialFilters, matchesCatalog, matchesPersonalRating, matchesTmdbRating,
} from '../src/data/catalogFilters.ts'

test('personal ratings support disjoint selections and missing values', () => {
  const ratings = [null, 1, 2, 3, 4, 5]
  assert.deepEqual(ratings.filter(rating => matchesPersonalRating(rating, [])), ratings)
  assert.deepEqual(ratings.filter(rating => matchesPersonalRating(rating, [2, 5])), [2, 5])
  assert.deepEqual(ratings.filter(rating => matchesPersonalRating(rating, [null])), [null])
  assert.deepEqual(ratings.filter(rating => matchesPersonalRating(rating, [2, 5, null])), [null, 2, 5])
})

test('TMDB bounds are inclusive and missing is distinct from zero', () => {
  const ratings = [null, 0, 5.9, 6, 7.25, 9.5, 10]
  const matching = changes => ratings.filter(rating =>
    matchesTmdbRating(rating, { ...initialFilters.tmdb, ...changes }),
  )
  assert.deepEqual(matching({}), ratings)
  assert.deepEqual(matching({ min: 6 }), [6, 7.25, 9.5, 10])
  assert.deepEqual(matching({ max: 6 }), [0, 5.9, 6])
  assert.deepEqual(matching({ min: 6, max: 9.5 }), [6, 7.25, 9.5])
  assert.deepEqual(matching({ min: 7.25, max: 7.25 }), [7.25])
  assert.deepEqual(matching({ min: 0, max: 0 }), [0])
  assert.deepEqual(matching({ min: 10, max: 10 }), [10])
  assert.deepEqual(matching({ includeUnrated: true }), [null])
  assert.deepEqual(matching({ min: 6, max: 9.5, includeUnrated: true }), [null, 6, 7.25, 9.5])
})

function movie(id, title, personalRating, tmdbRating, genre, hasPersonalMarks = false) {
  return {
    id, title, originalTitle: title, people: [], genreDetails: [{ name: genre }],
    availability: 'available', watched: true, personalRating, tmdbRating, rating: 9, hasPersonalMarks,
  }
}

test('rating blocks combine with search and genres without using IMDb or marks', () => {
  const fixtures = [
    movie(1, 'Тест A', 2, 6, 'Драма'),
    movie(2, 'Тест B', null, null, 'Драма', true),
    movie(3, 'Тест C', 5, 6, 'Драма'),
    movie(4, 'Другой', 2, 6, 'Драма'),
    movie(5, 'Тест E', 2, 6, 'Комедия'),
    movie(6, 'Тест F', 2, 5.9, 'Драма'),
  ]
  const filters = {
    ...initialFilters, genres: ['name:драма'], rating: [2, null],
    tmdb: { min: 6, max: 8, includeUnrated: true },
  }
  const matching = settings => fixtures.filter(item => matchesCatalog(item, settings, 'тест')).map(item => item.id)
  assert.deepEqual(matching(filters), [1, 2])
  assert.deepEqual(matching({ ...filters, tmdb: { ...filters.tmdb, includeUnrated: false } }), [1])
})

test('filtering leaves selected sort behavior intact', () => {
  const fixtures = [
    movie(2, 'Тест', 5, 6, 'Драма'),
    movie(3, 'Альфа', null, null, 'Драма'),
    movie(1, 'Тест', 5, 6, 'Драма'),
  ]
  for (const sort of ['rating_asc', 'rating_desc', 'tmdb_asc', 'tmdb_desc']) {
    const result = fixtures.filter(item => matchesCatalog(item, initialFilters, ''))
      .sort((a, b) => compareMovies(a, b, sort))
    assert.deepEqual(result.map(item => item.id), [1, 2, 3])
  }
})
