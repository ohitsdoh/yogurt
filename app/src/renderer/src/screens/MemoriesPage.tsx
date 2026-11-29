import { useEffect, useMemo, useState } from 'react'
import { KINDS, sourceRoute, type MemoriesView, type Fact, type Kind } from '../../../shared/memories'
import { t } from '../../../shared/i18n'
import { Lightbulb, Pencil, Plus, Search, Trash2 } from '../components/Icons'
import { dayLabel } from '../dates'
import { LibraryEmpty } from './Home'
import '../fork.css'

/**
 * Fork addition: the Memories page. Everything Yogurt has learned from meetings and Ask threads (main/memories/), by
 * kind, with where each fact came from; edit, delete or add any of it, and learn it all again (with Claude, for a
 * sharper pass).
 */
const LABELS: Record<Kind, string> = { me: 'About you', person: t('People'), project: 'Projects', decision: 'Decisions', commitment: 'Commitments', other: t('Other') }

export function MemoriesPage({ go }: { go: (route: string) => void }) {
  const [view, setView] = useState<MemoriesView>()
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState<{ kind: Kind; subject: string; text: string }>()
  useEffect(() => {
    const load = () => void window.yogurt.memories.get().then(setView)
    load()
    return window.yogurt.memories.onChange(load)
  }, [])
  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    return (view?.facts ?? []).filter((f) => !q || `${f.subject} ${f.text}`.toLocaleLowerCase().includes(q))
  }, [view, query])

  return <div data-testid="memories-page" className="native-folder">
    <div className="native-library"><div className="memories-page">
      <header className="memories-head">
        <div>
          <h1><Lightbulb size={20} aria-hidden="true" /> Memories</h1>
          <p className="memories-note">What Yogurt has learned from your meetings and Ask conversations. Ask uses it in every answer.
            {view && <> {view.facts.length} {view.facts.length === 1 ? 'fact' : 'facts'}{view.relearning ? ' · relearning with Claude…' : view.pending ? ` · learning from ${view.pending} more…` : '.'}</>}</p>
        </div>
        <div className="memories-actions">
          {/* fork: every decision across folders (Decisions.tsx) */}
          <button type="button" className="workspace-button" data-testid="memories-decisions" onClick={() => go('/decisions')}>Decision log</button>
          <button type="button" className="workspace-button" disabled={view?.relearning} onClick={() => void window.yogurt.memories.relearn({ claude: false })} title="Read every meeting and thread again with the local model">Relearn</button>
          <button type="button" className="workspace-button primary" disabled={view?.relearning} data-testid="memories-relearn-claude" onClick={() => void window.yogurt.memories.relearn({ claude: true })}
            title="Read every meeting and thread again with Claude Code (sends them to Anthropic)">{view?.relearning ? 'Relearning…' : 'Relearn with Claude'}</button>
        </div>
      </header>

      <div className="memories-tools">
        <label className="memories-search"><Search size={14} aria-hidden="true" /><input placeholder={t('Search…')} aria-label="Search memories" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <button type="button" className="ghost-btn" data-testid="memories-add" onClick={() => setAdding({ kind: 'person', subject: '', text: '' })}><Plus size={14} aria-hidden="true" />Add</button>
      </div>
      {adding && <FactForm value={adding} onCancel={() => setAdding(undefined)}
        onSave={(f) => { void window.yogurt.memories.add(f); setAdding(undefined) }} />}

      {view && !view.facts.length && <LibraryEmpty testId="memories-empty" icon={<Lightbulb size={28} aria-hidden="true" />} title="Nothing learned yet"
        description={'Memories come from each meeting once its summary is written, and from what you tell Ask ("remember that …").'} />}
      {KINDS.map((kind) => {
        const facts = shown.filter((f) => f.kind === kind)
        return facts.length > 0 && <section key={kind} className="memories-group"><h2>{LABELS[kind]}</h2>
          <ul>{facts.map((f) => <FactRow key={f.id} fact={f} go={go} />)}</ul>
        </section>
      })}
    </div></div>
  </div>
}

function FactRow({ fact, go }: { fact: Fact; go: (route: string) => void }) {
  const [editing, setEditing] = useState(false)
  if (editing) return <li className="memories-fact"><FactForm value={fact} onCancel={() => setEditing(false)} onSave={(f) => { void window.yogurt.memories.edit(fact.id, f); setEditing(false) }} /></li>
  return <li className="memories-fact row-swap" data-testid="memories-fact">
    <div className="memories-fact-body">
      <p>{fact.subject && fact.kind !== 'me' && <strong>{fact.subject}: </strong>}{fact.text}</p>
      <p className="memories-sources">{fact.sources.map((s, i) => <span key={i}>
        {s.type === 'you' ? <span>You told it</span>
          : <button type="button" className="text-action" onClick={() => { const to = sourceRoute(s); if (to) go(to) }}>{s.title}</button>}
        {' '}<span className="memories-day">{dayLabel(s.at)}</span>
      </span>)}{fact.edited && <span className="memories-day">edited</span>}</p>
    </div>
    <div className="row-swap-actions memories-fact-actions">
      <button type="button" className="ghost-btn workspace-icon" aria-label={t('Edit')} title={t('Edit')} onClick={() => setEditing(true)}><Pencil size={14} aria-hidden="true" /></button>
      <button type="button" className="ghost-btn workspace-icon" aria-label={t('Remove')} title={t('Remove')} onClick={() => void window.yogurt.memories.remove(fact.id)}><Trash2 size={14} aria-hidden="true" /></button>
    </div>
  </li>
}

function FactForm({ value, onSave, onCancel }: { value: { kind: Kind; subject: string; text: string }; onSave: (f: { kind: Kind; subject: string; text: string }) => void; onCancel: () => void }) {
  const [f, setF] = useState(value)
  return <form className="memories-form" onSubmit={(e) => { e.preventDefault(); if (f.text.trim()) onSave(f) }} onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }}>
    <select aria-label="Kind" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Kind })}>{KINDS.map((k) => <option key={k} value={k}>{LABELS[k]}</option>)}</select>
    {f.kind !== 'me' && <input aria-label="About" placeholder="About (a person, a project…)" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} />}
    <input aria-label="Fact" placeholder="What to remember" autoFocus value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
    <button type="submit" className="workspace-button primary" disabled={!f.text.trim()}>{t('Save')}</button>
    <button type="button" className="ghost-btn" onClick={onCancel}>{t('Cancel')}</button>
  </form>
}
