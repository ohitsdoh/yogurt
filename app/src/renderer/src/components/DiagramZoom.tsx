import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { X } from './Icons'

/**
 * Fork addition: a diagram (Diagram.tsx) over the whole window, to zoom into. Starts fitted; pinch or ⌘/Ctrl-scroll
 * zooms around the pointer, scroll or drag pans, + − 0 from the keyboard, Esc closes.
 */
const MIN = 0.2, MAX = 8, STEP = 1.25

export function DiagramZoom({ svg, onClose }: { svg: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number } | null>(null)

  /** the diagram at its own size (its viewBox), centred and scaled to fit the window */
  const fit = () => {
    const box = stage.current?.getBoundingClientRect(), el = content.current?.querySelector('svg')
    if (!box || !el) return
    const vb = el.viewBox.baseVal
    const w = vb?.width || el.getBoundingClientRect().width, h = vb?.height || el.getBoundingClientRect().height
    el.style.width = `${w}px`; el.style.height = `${h}px`; el.style.maxWidth = 'none'
    const scale = Math.min(MAX, Math.max(MIN, Math.min((box.width - 64) / w, (box.height - 64) / h)))
    setView({ scale, x: (box.width - w * scale) / 2, y: (box.height - h * scale) / 2 })
  }
  useLayoutEffect(() => { dialog.current?.showModal(); fit() }, [])

  /** zooms by `by` keeping the point under (cx, cy) in place (the stage's centre by default) */
  const zoom = (by: number, cx?: number, cy?: number) => setView((v) => {
    const box = stage.current!.getBoundingClientRect()
    const px = (cx ?? box.left + box.width / 2) - box.left, py = (cy ?? box.top + box.height / 2) - box.top
    const scale = Math.min(MAX, Math.max(MIN, v.scale * by))
    const k = scale / v.scale
    return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
  })

  // wheel needs { passive: false } to keep the page from scrolling, which React's onWheel can't ask for
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])

  const down = (e: ReactPointerEvent) => { if (e.button === 0) { drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId) } }
  const move = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d) return
    drag.current = { x: e.clientX, y: e.clientY }
    setView((v) => ({ ...v, x: v.x + e.clientX - d.x, y: v.y + e.clientY - d.y }))
  }

  // React passes a portal's events up its own tree: the Ask panel (a dialog too) would take this one's cancel as its own
  return createPortal(<dialog ref={dialog} className="diagram-zoom" aria-label="Diagram" onClose={onClose} onCancel={(e) => e.stopPropagation()}
    onKeyDown={(e) => {
      // its keys are its own: Esc closes only this (the dialog does that itself), not the Ask panel or note behind it
      e.stopPropagation()
      if (e.key === '+' || e.key === '=') zoom(STEP); else if (e.key === '-') zoom(1 / STEP); else if (e.key === '0') fit()
    }}>
    <div className="diagram-zoom-bar">
      <button type="button" className="ghost-btn" aria-label="Zoom out" onClick={() => zoom(1 / STEP)}>−</button>
      <span className="diagram-zoom-level">{Math.round(view.scale * 100)}%</span>
      <button type="button" className="ghost-btn" aria-label="Zoom in" onClick={() => zoom(STEP)}>+</button>
      <button type="button" className="ghost-btn" onClick={fit}>Fit</button>
      <button type="button" className="ghost-btn" aria-label="Close" onClick={() => dialog.current?.close()}><X size={14} aria-hidden="true" /></button>
    </div>
    <div ref={stage} className="diagram-zoom-stage" data-dragging={!!drag.current || undefined}
      onPointerDown={down} onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
      <div ref={content} className="diagram-zoom-content" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  </dialog>, document.body)
}
