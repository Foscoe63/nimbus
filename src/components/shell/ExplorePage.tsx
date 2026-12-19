import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { Tabs } from '../common'
import { EXPLORE } from './exploreData'
import { PageHeader } from './PageHeader'
import { useT } from '../../lib/i18n/useT'

export function ExplorePage({ onStart }: { onStart(prompt: string): void }) {
  const t = useT()
  const [cat, setCat] = useState<string>('all')
  const cats = cat === 'all' ? EXPLORE : EXPLORE.filter((c) => c.id === cat)
  return (
    <div className="pg">
      <PageHeader left={<h1 className="pg-title">{t('shell.explore.title')}</h1>} />
      <div className="pg-scroll">
        <div className="pg-body">
          <p className="pg-intro">{t('shell.explore.intro')}</p>
          <Tabs
            size="md"
            value={cat}
            onChange={setCat}
            aria-label={t('shell.explore.categories')}
            tabs={[{ id: 'all', label: t('shell.explore.all') }, ...EXPLORE.map((c) => ({ id: c.id, label: c.label }))]}
          />
          {cats.map((c) => (
            <section key={c.id} className="ex-section">
              <h2 className="ex-heading"><c.icon size={16} /> {c.label}</h2>
              <div className="ex-grid">
                {c.examples.map((e) => (
                  <button key={e.title} type="button" className="ex-card" onClick={() => onStart(e.prompt)}>
                    <span className="ex-card-title">{e.title}<ArrowUpRight size={14} /></span>
                    <span className="ex-card-text">{e.prompt.trim()}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}