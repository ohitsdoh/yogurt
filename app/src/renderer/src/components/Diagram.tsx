import { useEffect, useId, useState } from 'react'
import { t } from '../../../shared/i18n'
import { isDiagram } from '../../../shared/fence'
import { Maximize2 } from './Icons'
import { DiagramZoom } from './DiagramZoom'

/**
 * Fork addition: a fenced block (shared/fence.ts) as it is shown: a ```mermaid one drawn as a diagram on this Mac,
 * any other as code. Mermaid loads the first time a diagram is shown, not at startup; strict security: no scripts or
 * links in what it draws. A diagram that doesn't parse shows its source instead, so nothing is lost.
 */
export function Fence({ language, source, pending }: { language: string; source: string; pending?: boolean }) {
  return isDiagram(language) ? <Diagram source={source} pending={pending} /> : <pre className="fence-code"><code>{source}</code></pre>
}

type Mermaid = typeof import('mermaid').default
type Theme = 'dark' | 'neutral'
let loading: Promise<Mermaid> | undefined
/** the theme mermaid was last set up with */
let current: Theme | undefined
async function mermaid(theme: Theme): Promise<Mermaid> {
  const m = await (loading ??= import('mermaid').then((x) => x.default))
  if (current !== theme) { m.initialize({ startOnLoad: false, securityLevel: 'strict', theme, fontFamily: 'inherit' }); current = theme }
  return m
}

const DARK = '(prefers-color-scheme: dark)'
/** the window's light or dark (Yogurt's own setting reaches it through nativeTheme) */
function useTheme(): Theme {
  const [dark, setDark] = useState(() => window.matchMedia(DARK).matches)
  useEffect(() => {
    const media = window.matchMedia(DARK), on = () => setDark(media.matches)
    on()
    media.addEventListener('change', on)
    return () => media.removeEventListener('change', on)
  }, [])
  return dark ? 'dark' : 'neutral'
}

export function Diagram({ source, pending }: { source: string; pending?: boolean }) {
  const id = 'diagram-' + useId().replace(/[^\w-]/g, '')
  const theme = useTheme()
  /** undefined while drawing, null when it doesn't parse */
  const [svg, setSvg] = useState<string | null>()
  const [zoomed, setZoomed] = useState(false)
  useEffect(() => {
    if (pending) return
    let live = true
    setSvg(undefined)
    void mermaid(theme).then((m) => m.render(id, source)).then((r) => { if (live) setSvg(r.svg) }, () => {
      // mermaid leaves its scratch element behind on a parse error
      document.getElementById('d' + id)?.remove()
      if (live) setSvg(null)
    })
    return () => { live = false }
  }, [source, pending, id, theme])
  if (svg) return <div className="diagram-frame">
    <div className="diagram" role="img" aria-label="Diagram" onClick={() => setZoomed(true)} dangerouslySetInnerHTML={{ __html: svg }} />
    <button type="button" className="ghost-btn workspace-icon diagram-zoom-open" aria-label="Zoom" title="Zoom" onClick={() => setZoomed(true)}><Maximize2 size={14} aria-hidden="true" /></button>
    {zoomed && <DiagramZoom svg={svg} onClose={() => setZoomed(false)} />}
  </div>
  if (pending || svg === undefined) return <div className="diagram diagram-pending" role="status">{t('Loading…')}</div>
  return <pre className="fence-code">{source}</pre>
}
