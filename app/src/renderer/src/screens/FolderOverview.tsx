import { useEffect, useRef, useState, type ReactNode } from 'react'
import { factDate, latestSource, sourceRoute, type Fact, type Kind } from '../../../shared/memories'
import type { FolderOverview as Overview, TimelineItem } from '../../../shared/overview'
import { BookOpen, FileText, Info, Lightbulb, MeetingFile, Pencil, Plus, RotateCw, Trash2 } from '../components/Icons'
import { dayLabel } from '../dates'
import { CITE } from '../../../shared/citations'
import { t } from '../../../shared/i18n'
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
    () => [window.yogurt.memories.onChange, window.yogurt.folders.onChange, window.yogurt.meetings.onChange], [folderId],
    v => { if (v && !since.current) { since.current = { at: v.seenAt, fresh: v.fresh }; look() } })
  if (!view || (!view.facts && !view.summary && !view.context)) return null
  const isNew = (f: Fact) => since.current?.at != null && f.updatedAt > since.current.at
  const fresh = since.current?.fresh ?? 0
  return <section className="folder-overview" data-testid="folder-overview" aria-label="Overview">
    <p className="folder-overview-label"><Lightbulb size={13} aria-hidden="true" />Overview · automatic{view.summary && <> · {dayLabel(view.summary.at)}</>}
      {fresh > 0 && <span className="folder-overview-fresh" data-testid="folder-overview-fresh">{fresh} new since you last looked</span>}</p>
    <Standing folderId={folderId} summary={view.summary} context={view.context} writing={view.writing} canWrite={view.facts > 0} go={go} />
    <FactList title="Decisions" kind="decision" folderId={folderId} changed={look} testId="folder-overview-decisions" facts={view.decisions} replaced={view.replaced} isNew={isNew} go={go}
      more={view.decisions.length > 0 && <button type="button" className="text-action" data-testid="folder-overview-log" onClick={() => go(`/decisions/${folderId}`)}>Decision log</button>} />
    <FactList title="Waiting on others" kind="commitment" folderId={folderId} changed={look} testId="folder-overview-commitments" facts={view.commitments} isNew={isNew} go={go} />
    {view.timeline.length > 0 && <Timeline items={view.timeline} go={go} />}
  </section>
}

/** where a fact came from, as a route: its newest meeting or note */
const factRoute = (f: Fact) => { const s = latestSource(f); return s && sourceRoute(s) }

/**
 * "Where it stands": each [n] mark is a link to the meeting or note the fact behind it came from (its words on hover).
 * Edit puts the person's own words in its place, kept over automatic rewrites; Rewrite writes it again now.
 */
function Standing({ folderId, summary, context, writing, canWrite, go }: { folderId: string; summary: Overview['summary']; context: string; writing: boolean; canWrite: boolean; go: (route: string) => void }) {
  const [draft, setDraft] = useState<string>()
  /** fork: the folder's context being edited: background the summary is written from (memories setContext) */
  const [about, setAbout] = useState<string>()
  const saveAbout = () => { if (about !== undefined) void window.yogurt.memories.setContext(folderId, about); setAbout(undefined) }
  const save = () => { if (draft !== undefined) void window.yogurt.memories.editSummary(folderId, draft); setDraft(undefined) }
  const rewrite = () => { setDraft(undefined); void window.yogurt.memories.rewriteSummary(folderId) }
  const cite = (n: string) => {
    const f = summary?.cites[Number(n) - 1], to = f && factRoute(f), from = f && latestSource(f)
    return to ? <button key={n} type="button" className="folder-overview-cite" data-testid="folder-overview-cite" title={`${f.text}${from ? ` (${from.title}, ${dayLabel(factDate(f))})` : ''}`}
      onClick={() => go(to)}>{n}</button> : <span key={n} className="folder-overview-cite" title={f ? f.text : 'This fact was removed'}>{n}</span>
  }
  // split on the marks: the odd parts are what they hold ("2" or "2, 5")
  const cited = (text: string) => text.split(CITE).map((part, i) => i % 2 ? <sup key={i}>{part.split(',').map((n) => cite(n.trim()))}</sup> : part)
  return <div className="folder-overview-row folder-overview-standing">
    <h3>Where it stands</h3>
    {draft !== undefined ? <div className="folder-overview-edit">
      <textarea data-testid="folder-overview-summary-input" aria-label="Where it stands" autoFocus rows={4} value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Escape') setDraft(undefined); else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save() }} />
      <div className="folder-overview-edit-actions">
        <button type="button" className="workspace-button" onClick={() => setDraft(undefined)}>{t('Cancel')}</button>
        <button type="button" className="workspace-button primary" data-testid="folder-overview-summary-save" onClick={save}>{t('Save')}</button>
      </div>
      <p className="folder-overview-quiet">Your words stay until you choose Rewrite. Leave it empty to go back to the written one.</p>
    </div> : <div>
      <p data-testid="folder-overview-summary" className={summary ? undefined : 'folder-overview-quiet'}>
        {summary ? cited(summary.text) : writing ? 'Writing…' : 'Written once Memories has learned a little more about this folder.'}
        {summary && writing && <span className="folder-overview-quiet"> · rewriting…</span>}
      </p>
      {summary?.edited && <p className="folder-overview-quiet" data-testid="folder-overview-edited">Written by you{summary.stale ? ' · newer facts have come in since' : ''}</p>}
      <div className="folder-overview-standing-actions">
        <button type="button" className="text-action" data-testid="folder-overview-summary-edit" onClick={() => setDraft(summary?.text ?? '')}><Pencil size={12} aria-hidden="true" />{t('Edit')}</button>
        {canWrite && <button type="button" className="text-action" data-testid="folder-overview-summary-rewrite" disabled={writing} onClick={rewrite}><RotateCw size={12} aria-hidden="true" />{writing ? 'Rewriting…' : 'Rewrite'}</button>}
        {about === undefined && <button type="button" className="text-action" data-testid="folder-overview-context-edit" onClick={() => setAbout(context)}><Info size={12} aria-hidden="true" />{context ? 'Edit context' : 'Add context'}</button>}
      </div>
    </div>}
    {about !== undefined ? <div className="folder-overview-edit folder-overview-context">
      <textarea data-testid="folder-overview-context-input" aria-label="Context for this overview" autoFocus rows={3} maxLength={2000} value={about} onChange={e => setAbout(e.target.value)}
        placeholder="What this folder is about, who's who, and what matters most. For example: Acme's 2027 renewal. Priya is our champion; procurement decides. Focus on pricing and the security review."
        onKeyDown={e => { if (e.key === 'Escape') setAbout(undefined); else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveAbout() }} />
      <div className="folder-overview-edit-actions">
        <button type="button" className="workspace-button" onClick={() => setAbout(undefined)}>{t('Cancel')}</button>
        <button type="button" className="workspace-button primary" data-testid="folder-overview-context-save" onClick={saveAbout}>{t('Save')}</button>
      </div>
      <p className="folder-overview-quiet">Read every time the overview is written, so it knows what matters here. Saving writes it again. Leave it empty to remove it.</p>
    </div> : context && <p className="folder-overview-quiet folder-overview-context" data-testid="folder-overview-context" title={context}>Context: {context}</p>}
  </div>
}

/**
 * Decisions or commitments, newest first, each linked to where it came from. Each can be edited or removed (it is a
 * memory: the Memories page shows the same one), and one can be added, filed in this folder.
 */
function FactList({ title, kind, folderId, changed, facts, go, testId, replaced, isNew, more }: { title: string; kind: Kind; folderId: string; changed: () => void; facts: Fact[]; go: (route: string) => void; testId: string; replaced?: Record<number, Fact[]>; isNew: (f: Fact) => boolean; more?: ReactNode }) {
  const [all, setAll] = useState(false)
  /** the fact being edited, or 'new' while adding one */
  const [editing, setEditing] = useState<number | 'new'>()
  const [text, setText] = useState('')
  const shown = all ? facts : facts.slice(0, 4)
  const when = (f: Fact) => { const to = factRoute(f); return to ? <button type="button" className="text-action" onClick={() => go(to)}>{dayLabel(factDate(f))}</button> : dayLabel(factDate(f)) }
  const edit = (to: number | 'new', words = '') => { setEditing(to); setText(words) }
  const save = () => {
    const words = text.trim()
    // the person's own change is not news to them: the folder counts as looked at again
    if (words) void (editing === 'new' ? window.yogurt.memories.add({ kind, subject: '', text: words, folderId }) : window.yogurt.memories.edit(editing!, { text: words })).then(changed)
    setEditing(undefined)
  }
  const form = <form className="folder-overview-fact-form" onSubmit={e => { e.preventDefault(); save() }}>
    <input data-testid={`${testId}-input`} aria-label={editing === 'new' ? title : t('Edit')} autoFocus value={text}
      placeholder={kind === 'decision' ? 'What was decided…' : 'Who owes what, by when…'} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setEditing(undefined) }} />
    <button type="submit" className="workspace-button primary" data-testid={`${testId}-save`} disabled={!text.trim()}>{t('Save')}</button>
    <button type="button" className="workspace-button" onClick={() => setEditing(undefined)}>{t('Cancel')}</button>
  </form>
  const links = [
    facts.length > 4 && <button key="all" type="button" className="text-action" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${facts.length}`}</button>,
    editing === undefined && <button key="add" type="button" className="text-action folder-overview-add" data-testid={`${testId}-add`} onClick={() => edit('new')}><Plus size={12} aria-hidden="true" />Add</button>,
    more,
  ].filter(Boolean)
  return <div className="folder-overview-row" data-testid={testId}>
    <h3>{title}</h3>
    {(shown.length > 0 || editing === 'new') && <ul>{shown.map(f => editing === f.id ? <li key={f.id}>{form}</li> : <li key={f.id} className="folder-overview-fact" data-new={isNew(f) || undefined}>
      <span>{f.text}</span> <span className="folder-overview-quiet">{when(f)}</span>
      <span className="folder-overview-fact-actions">
        <button type="button" className="ghost-btn workspace-icon" data-testid="folder-overview-fact-edit" aria-label={t('Edit')} title={t('Edit')} onClick={() => edit(f.id, f.text)}><Pencil size={12} aria-hidden="true" /></button>
        <button type="button" className="ghost-btn workspace-icon" data-testid="folder-overview-fact-remove" aria-label={t('Remove')} title={t('Remove')} onClick={() => void window.yogurt.memories.remove(f.id)}><Trash2 size={12} aria-hidden="true" /></button>
      </span>
      {replaced?.[f.id]?.map(old => <div key={old.id} className="folder-overview-replaced" data-testid="folder-overview-replaced">replaced <s>{old.text}</s> <span className="folder-overview-quiet">{when(old)}</span></div>)}
    </li>)}
      {editing === 'new' && <li>{form}</li>}</ul>}
    {links.length > 0 && <div className="folder-overview-more">{links.flatMap((l, i) => i ? [' · ', l] : [l])}</div>}
  </div>
}

function Timeline({ items, go }: { items: TimelineItem[]; go: (route: string) => void }) {
  const [open, setOpen] = useState(false)
  const icon = (t: TimelineItem['type']) => t === 'meeting' ? <MeetingFile size={13} aria-hidden="true" /> : t === 'note' ? <FileText size={13} aria-hidden="true" /> : <BookOpen size={13} aria-hidden="true" />
  return <div className="folder-overview-row">
    <h3><button type="button" className="text-action" data-testid="folder-overview-timeline-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>Timeline {open ? '▾' : '▸'}</button></h3>
    {open && <ul className="folder-overview-timeline" data-testid="folder-overview-timeline">{items.map(i => <li key={`${i.type}:${i.id}`}>
      <time className="folder-overview-quiet">{dayLabel(i.at)}</time>{icon(i.type)}
      {i.type === 'decision' ? <span>{i.title}</span> : <button type="button" className="text-action" onClick={() => go(`/note/${i.id}`)}>{i.title}</button>}
    </li>)}</ul>}
  </div>
}
