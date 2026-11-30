import { useEffect, useState } from 'react'
import type { RecapStatus } from '../../../shared/recap'
import { LoadingContent } from './LoadingContent'
import { Check, ChevronDown } from './Icons'

const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/**
 * Fork addition: Settings' Daily recap (main/recap/): the work machine whose Claude Code sessions are read (an ssh host,
 * empty for off), the hour, and a button to write one now. Says when the last one was written, or why it failed.
 */
export function DailyRecap() {
  const [s, setS] = useState<RecapStatus>()
  const [host, setHost] = useState('')
  const [said, setSaid] = useState<{ ok: true; id: string } | { ok: false; text: string } | null>(null)
  useEffect(() => {
    const load = () => void window.yogurt.recap.get().then((r) => { setS(r); setHost((h) => (document.activeElement?.id === 'recap-host' ? h : r.host)) })
    load()
    return window.yogurt.recap.onChange(load)
  }, [])
  const save = async (nextHost: string, hour: number) => {
    if (!s || (nextHost.trim() === s.host && hour === s.hour)) return
    if (!(await window.yogurt.recap.set(nextHost, hour))) { setSaid({ ok: false, text: 'That isn’t a host name. Use the name you ssh to, like ubuntu12.' }); setHost(s.host); return }
    setSaid(null)
    setS(await window.yogurt.recap.get())
  }
  const runNow = async () => {
    setSaid(null)
    const r = await window.yogurt.recap.run().catch((e: unknown) => ({ error: String(e) }))
    setSaid('id' in r ? { ok: true, id: r.id } : { ok: false, text: r.error })
  }
  const last = s?.last && new Date(s.last.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return (
    <>
      <h2 className="settings-section-heading">Daily recap</h2>
      <LoadingContent pending={!s} testId="recap-loading"><div data-testid="recap" className="settings-group">
        <div className="settings-row">
          <div className="settings-row-copy">
            <label htmlFor="recap-host" className="settings-label">Work machine</label>
            <p className="settings-description">Each morning, the Claude on this machine (over ssh) reads your Claude Code sessions there and your meetings here, and writes what you did into a note in the Daily recap folder. Leave it empty to turn it off.</p>
          </div>
          <input id="recap-host" data-testid="recap-host" value={host} placeholder="ubuntu12" maxLength={253} autoComplete="off" spellCheck={false} dir="ltr"
            onChange={(e) => setHost(e.target.value)} onBlur={() => s && void save(host, s.hour)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
            className="settings-name-field" />
        </div>
        {s?.host && <div className="settings-row">
          <label htmlFor="recap-hour" className="settings-label settings-row-copy">Written at</label>
          <span className="settings-select-wrap">
            <select id="recap-hour" data-testid="recap-hour" value={s.hour} onChange={(e) => void save(s.host, Number(e.target.value))} className="settings-select">
              {HOURS.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
            </select>
            <ChevronDown size={14} aria-hidden="true" />
          </span>
        </div>}
        {s?.host && <div className="settings-row">
          <div className="settings-row-copy" aria-live="polite">
            <p className="settings-label">{s.running ? 'Writing your recap…' : last ? `Last written ${last}` : 'None written yet'}</p>
            {s.last?.id && !s.running && <button data-testid="recap-open-last" className="ghost-btn" onClick={() => window.yogurt.nav.go(`/note/${s.last!.id}`)}>Open it</button>}
            {said?.ok === true && <p className="settings-backup-status text-ink"><span className="flex items-center gap-1.5"><Check size={14} aria-hidden="true" className="text-muted" />Written.</span>
              <button className="ghost-btn" onClick={() => window.yogurt.nav.go(`/note/${said.id}`)}>Open it</button></p>}
            {(said?.ok === false ? said.text : !s.running && s.error) && <p data-testid="recap-error" role="alert" className="settings-description text-danger">{said?.ok === false ? said.text : s.error}</p>}
          </div>
          <button data-testid="recap-run" disabled={s.running} onClick={() => void runNow()} className="workspace-button settings-action">{s.running ? 'Writing…' : 'Write one now'}</button>
        </div>}
      </div></LoadingContent>
    </>
  )
}
