import { useEffect, useRef, useState, type DependencyList } from 'react'

/** a change notice to listen to: called with what to run, gives back how to stop (window.yogurt.*.onChange) */
export type Subscribe = (cb: () => void) => () => void

/**
 * Fork addition: what main has, read now and again whenever one of the given notices fires; a read overtaken by a
 * newer one is dropped, and a failed read keeps what was shown. Undefined until the first read arrives. The notices
 * are given as a function, read when the effect runs (never while rendering).
 * onLoad sees each result first (for one-time work on the first one).
 */
export function useLive<T>(read: () => Promise<T>, events: () => Subscribe[], deps: DependencyList, onLoad?: (value: T) => void): T | undefined {
  const [value, setValue] = useState<T>()
  const latest = useRef({ read, onLoad })
  latest.current = { read, onLoad }
  useEffect(() => {
    let seq = 0
    const load = () => {
      const current = ++seq
      void latest.current.read().then(v => { if (current !== seq) return; latest.current.onLoad?.(v); setValue(v) }, () => {})
    }
    setValue(undefined)
    load()
    const offs = events().map(on => on(load))
    return () => { seq++; offs.forEach(off => off()) }
    // the notices are fixed for the deps given
  }, deps)
  return value
}

/** a folder's page was looked at (FolderOverview): the sidebar's "new" dots read again, without a broadcast from main */
const SEEN = 'yogurt:folder-seen'
export const folderSeen = () => window.dispatchEvent(new Event(SEEN))
export const onFolderSeen: Subscribe = cb => { window.addEventListener(SEEN, cb); return () => window.removeEventListener(SEEN, cb) }
