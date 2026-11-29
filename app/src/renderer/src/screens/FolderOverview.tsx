import { useEffect, useRef, useState, type ReactNode } from 'react'
import { factDate, latestSource, sourceRoute, type Fact } from '../../../shared/memories'
import type { FolderOverview as Overview, TimelineItem } from '../../../shared/overview'
import { BookOpen, FileText, Lightbulb, MeetingFile } from '../components/Icons'
import { dayLabel } from '../dates'
import { folderSeen, useLive } from '../useLive'
import '../fork.css'

/**
 * Fork addition: a folder's overview, at the top of its page (main/memories/overview.ts): where it stands, written by
 * the model from what Memories learned from the folder's meetings and notes; its decisions and open commitments, each
 * linked to where it came from; and what happened lately. It fills itself in; nothing shows until there is something.
 */
export function FolderOverview({ folderId, go }: { folderId: string; go: (route: string) => void }) {
  // what was new when the page opened stays marked for this visit; looking at the page marks it seen (and leaving it)
  const since = useRef<{ at: number | null; fresh: number }>(undefined)
  const look = () => void window.yogurt.memories.seen(folderId).then(folderSeen, () => {})
  useEffect(() => { since.current = undefined; return look }, [folderId])
  const view = useLive<Overview | null>(() => window.yogurt.memories.folder(folderId),
    () => [window.yogurt.memories.onChange, window.yogurt.folders.onChange, window.yogurt.docs.onChange, window.yogurt.meetings.onChange], [folderId],
    v => { if (v && !since.current) { since.current = { at: v.seenAt, fresh: v.fresh }; look() } })
  if (!view || (!view.facts && !view.summary)) return null
  const isNew = (f: Fact) => since.current?.at != null && f.updatedAt > since.current.at
  const fresh = since.current?.fresh ?? 0
  return <section className="folder-overview" data-testid="folder-overview" aria-label="Overview">
    <p className="folder-overview-label"><Lightbulb size={13} aria-hidden="true" />Overview · automatic{view.summary && <> · {dayLabel(view.summary.at)}</>}
      {fresh > 0 && <span className="folder-overview-fresh" data-testid="folder-overview-fresh">{fresh} new since you last looked</span>}</p>
    <div className="folder-overview-row">
      <h3>Where it stands</h3>
      <p data-testid="folder-overview-summary" className={view.summary ? undefined : 'folder-overview-quiet'}>
        {view.summary?.text ?? (view.writing ? 'Writing…' : 'Written once Memories has learned a little more about this folder.')}
        {view.summary && view.writing && <span className="folder-overview-quiet"> · updating…</span>}
      </p>
    </div>
    {view.decisions.length > 0 && <FactList title="Decisions" testId="folder-overview-decisions" facts={view.decisions} replaced={view.replaced} isNew={isNew} go={go}
      more={<button type="button" className="text-action folder-overview-more" data-testid="folder-overview-log" onClick={() => go(`/decisions/${folderId}`)}>Decision log</button>} />}
    {view.commitments.length > 0 && <FactList title="Waiting on others" testId="folder-overview-commitments" facts={view.commitments} isNew={isNew} go={go} />}
    {view.timeline.length > 0 && <Timeline items={view.timeline} go={go} />}
  </section>
}

/** where a fact came from, as a route: its newest meeting or note */
const factRoute = (f: Fact) => { const s = latestSource(f); return s && sourceRoute(s) }

function FactList({ title, facts, go, testId, replaced, isNew, more }: { title: string; facts: Fact[]; go: (route: string) => void; testId: string; replaced?: Record<number, Fact[]>; isNew: (f: Fact) => boolean; more?: ReactNode }) {
  const [all, setAll] = useState(false)
  const shown = all ? facts : facts.slice(0, 4)
  const when = (f: Fact) => { const to = factRoute(f); return to ? <button type="button" className="text-action" onClick={() => go(to)}>{dayLabel(factDate(f))}</button> : dayLabel(factDate(f)) }
  return <div className="folder-overview-row" data-testid={testId}>
    <h3>{title}</h3>
    <ul>{shown.map(f => <li key={f.id} data-new={isNew(f) || undefined}>
      <span>{f.text}</span> <span className="folder-overview-quiet">{when(f)}</span>
      {replaced?.[f.id]?.map(old => <div key={old.id} className="folder-overview-replaced" data-testid="folder-overview-replaced">replaced <s>{old.text}</s> <span className="folder-overview-quiet">{when(old)}</span></div>)}
    </li>)}</ul>
    {(facts.length > 4 || more) && <div className="folder-overview-more">
      {facts.length > 4 && <button type="button" className="text-action" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${facts.length}`}</button>}{facts.length > 4 && more && ' · '}{more}
    </div>}
  </div>
}

function Timeline({ items, go }: { items: TimelineItem[]; go: (route: string) => void }) {
  const [open, setOpen] = useState(false)
  const icon = (t: TimelineItem['type']) => t === 'meeting' ? <MeetingFile size={13} aria-hidden="true" /> : t === 'note' ? <FileText size={13} aria-hidden="true" /> : <BookOpen size={13} aria-hidden="true" />
  return <div className="folder-overview-row">
    <h3><button type="button" className="text-action" data-testid="folder-overview-timeline-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>Timeline {open ? '▾' : '▸'}</button></h3>
    {open && <ul className="folder-overview-timeline" data-testid="folder-overview-timeline">{items.map(i => <li key={`${i.type}:${i.id}`}>
      <time className="folder-overview-quiet">{dayLabel(i.at)}</time>{icon(i.type)}
      {i.type === 'decision' ? <span>{i.title}</span> : <button type="button" className="text-action" onClick={() => go(i.type === 'meeting' ? `/note/${i.id}` : `/doc/${i.id}`)}>{i.title}</button>}
    </li>)}</ul>}
  </div>
}
