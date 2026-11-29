import { useMemo, useState } from 'react'
import type { DecisionEntry } from '../../../shared/overview'
import { factDate, latestSource, sourceRoute } from '../../../shared/memories'
import { language } from '../../../shared/i18n'
import { BookOpen } from '../components/Icons'
import { dayLabel } from '../dates'
import { LibraryEmpty } from './Home'
import { useLive } from '../useLive'
import '../fork.css'

/**
 * Fork addition: the Decision log. Every decision Memories learned, across folders, newest first and by week; narrowed
 * to a folder or to someone who was in the meeting; decisions later replaced shown struck through, or left out.
 */
/** the Monday a moment's week starts on, at midnight local time */
export function weekOf(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.getTime()
}

export function DecisionsPage({ go, folderId }: { go: (route: string) => void; folderId?: string }) {
  const [folder, setFolder] = useState(folderId ?? '')
  const [person, setPerson] = useState('')
  const [replaced, setReplaced] = useState(false)
  // who was in a meeting comes from the meeting, so a changed attendee list changes the log too
  const log = useLive(() => window.yogurt.memories.decisions(), () => [window.yogurt.memories.onChange, window.yogurt.folders.onChange, window.yogurt.meetings.onChange], [])
  const folders = useMemo(() => [...new Map((log ?? []).flatMap(e => e.folders).map(f => [f.id, f])).values()].sort((a, b) => a.name.localeCompare(b.name)), [log])
  const people = useMemo(() => [...new Set((log ?? []).flatMap(e => e.people))].sort((a, b) => a.localeCompare(b)), [log])
  const shown = (log ?? []).filter(e => (replaced || !e.fact.supersededBy) && (!folder || e.folders.some(f => f.id === folder)) && (!person || e.people.includes(person)))
  const byWeek = new Map<number, DecisionEntry[]>()
  for (const e of shown) { const w = weekOf(factDate(e.fact)); byWeek.set(w, [...byWeek.get(w) ?? [], e]) }
  const weeks = [...byWeek]

  return <div data-testid="decisions-page" className="native-folder"><div className="native-library"><div className="memories-page">
    <header className="memories-head">
      <div>
        <h1><BookOpen size={20} aria-hidden="true" /> Decision log</h1>
        <p className="memories-note">Every decision Memories learned from your meetings and notes, newest first.{log && <> {shown.length} shown.</>}</p>
      </div>
    </header>
    <div className="memories-tools decisions-filters">
      <select aria-label="Folder" data-testid="decisions-folder" value={folder} onChange={e => setFolder(e.target.value)}>
        <option value="">All folders</option>{folders.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
      <select aria-label="Person" data-testid="decisions-person" value={person} onChange={e => setPerson(e.target.value)}>
        <option value="">Anyone</option>{people.map(p => <option key={p} value={p}>{p}</option>)}
      </select>
      <label className="decisions-replaced"><input type="checkbox" data-testid="decisions-replaced" checked={replaced} onChange={e => setReplaced(e.target.checked)} />Show replaced</label>
    </div>
    {log && !shown.length && <LibraryEmpty testId="decisions-empty" icon={<BookOpen size={28} aria-hidden="true" />} title="No decisions here yet"
      description="Decisions appear as Memories learns them from meetings and notes." />}
    {weeks.map(([week, entries]) => <section key={week} className="memories-group">
      <h2>Week of {new Date(week).toLocaleDateString(language(), { month: 'short', day: 'numeric', year: 'numeric' })}</h2>
      <ul>{entries.map(({ fact, folders: homes }) => {
        const s = latestSource(fact)
        return <li key={fact.id} className="memories-fact" data-testid="decision-entry" data-replaced={fact.supersededBy ? true : undefined}>
          <div className="memories-fact-body">
            <p>{fact.subject && <strong>{fact.subject}: </strong>}{fact.supersededBy ? <s>{fact.text}</s> : fact.text}{fact.supersededBy && <span className="memories-day"> · replaced</span>}</p>
            <p className="memories-sources">
              {s ? <button type="button" className="text-action" onClick={() => go(sourceRoute(s)!)}>{s.title}</button> : null}
              <span className="memories-day">{dayLabel(factDate(fact))}</span>
              {homes.map(h => <button key={h.id} type="button" className="text-action" onClick={() => go(`/folder/${h.id}`)}>{h.name}</button>)}
            </p>
          </div>
        </li>
      })}</ul>
    </section>)}
  </div></div></div>
}
