import { useState } from 'react'
import type { RecommendationTag, RecommendationTagDictionary } from '../data/recommendationApi'
import { CatalogMenu } from './CatalogControls'

type TagSelection = {
  selected: string[]
  toggle: (id: string) => void
}

function TagGroup({ label, tags, selected, toggle }: TagSelection & { label: string; tags: RecommendationTag[] }) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLocaleLowerCase('ru')
  const visible = tags.filter(tag => tag.label.toLocaleLowerCase('ru').includes(query))
  const count = tags.filter(tag => selected.includes(tag.id)).length

  return <CatalogMenu label={label} value={count ? `${label} · ${count}` : undefined} active={count > 0}>
    {close => <div className="recommendation-tag-menu">
      <input
        type="search"
        value={search}
        aria-label={`Поиск тегов в группе «${label}»`}
        placeholder="Найти тег"
        onChange={event => setSearch(event.target.value)}
      />
      <div className="recommendation-tag-options">
        {visible.map(tag => <label key={tag.id}>
          <input type="checkbox" checked={selected.includes(tag.id)} onChange={() => toggle(tag.id)} />
          {tag.label}
        </label>)}
        {!visible.length && <p role="status">Теги не найдены.</p>}
      </div>
      <button type="button" className="recommendation-tag-done" onClick={() => { setSearch(''); close() }}>
        Готово · {count}
      </button>
    </div>}
  </CatalogMenu>
}

export function RecommendationTagPicker({ dictionary, selected, toggle }: TagSelection & {
  dictionary: RecommendationTagDictionary
}) {
  const chosen = dictionary.tags.filter(tag => selected.includes(tag.id))
  return <>
    <div className="recommendation-tag-groups">
      {Object.entries(dictionary.groups).map(([id, label]) => <TagGroup
        key={id} label={label} tags={dictionary.tags.filter(tag => tag.group === id)}
        selected={selected} toggle={toggle}
      />)}
    </div>
    {!!chosen.length && <ul aria-label="Выбранные теги" className="recommendation-tag-chips">
      {chosen.map(tag => <li key={tag.id}>
        <button type="button" onClick={() => toggle(tag.id)} aria-label={`Убрать тег «${tag.label}»`}>
          {tag.mode === 'exclude' && 'Исключить · '}{tag.label} <span aria-hidden="true">×</span>
        </button>
      </li>)}
    </ul>}
  </>
}
