import type { IpcMain } from 'electron'
import { asKind, type BrainView } from '../../shared/brain'
import { text as clip } from '../ipcArgs'
import type { Brain } from '.'

/** Fork addition: the Brain page's calls (preload's yogurt.brain), each checked before it is used */
export function hookBrainIpc(ipc: IpcMain, brain: Brain) {
  /** text from the page, trimmed; blank is none */
  const text = (t: unknown, max = 2000) => clip(t, max)?.trim() || undefined
  const id = (x: unknown) => Number.isInteger(x) ? x as number : undefined
  const view = (): BrainView => ({ facts: brain.facts(), pending: brain.pending(), relearning: brain.relearning() })
  ipc.handle('brain:get', () => view())
  ipc.handle('brain:add', (_e, f: { kind?: unknown; subject?: unknown; text?: unknown }) => {
    const t = text(f?.text)
    if (t) brain.add({ kind: asKind(f.kind) ?? 'other', subject: text(f.subject, 200) ?? '', text: t })
  })
  ipc.handle('brain:edit', (_e, factId: unknown, f: { kind?: unknown; subject?: unknown; text?: unknown }) => {
    const n = id(factId)
    if (n !== undefined) brain.edit(n, { kind: asKind(f?.kind), subject: clip(f?.subject, 200), text: text(f?.text) })
  })
  ipc.handle('brain:remove', (_e, factId: unknown) => { const n = id(factId); if (n !== undefined) brain.remove(n) })
  ipc.handle('brain:relearn', (_e, o: { claude?: unknown }) => { void brain.relearn({ claude: o?.claude === true }) })
}
