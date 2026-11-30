import type { IpcMain } from 'electron'
import { asKind, type MemoriesView } from '../../shared/memories'
import { isId, text as clip } from '../ipcArgs'
import type { Memories } from '.'

/** Fork addition: the Memories page's calls (preload's yogurt.memories), each checked before it is used */
export function hookMemoriesIpc(ipc: IpcMain, memories: Memories) {
  /** text from the page, trimmed; blank is none */
  const text = (t: unknown, max = 2000) => clip(t, max)?.trim() || undefined
  const id = (x: unknown) => Number.isInteger(x) ? x as number : undefined
  const view = (): MemoriesView => ({ facts: memories.facts(), pending: memories.pending(), relearning: memories.relearning() })
  ipc.handle('memories:get', () => view())
  ipc.handle('memories:add', (_e, f: { kind?: unknown; subject?: unknown; text?: unknown; folderId?: unknown }) => {
    const t = text(f?.text)
    // fork: added in a folder's overview, filed there
    if (t) memories.add({ kind: asKind(f.kind) ?? 'other', subject: text(f.subject, 200) ?? '', text: t }, isId(f.folderId) ? f.folderId : undefined)
  })
  ipc.handle('memories:edit', (_e, factId: unknown, f: { kind?: unknown; subject?: unknown; text?: unknown }) => {
    const n = id(factId)
    if (n !== undefined) memories.edit(n, { kind: asKind(f?.kind), subject: clip(f?.subject, 200), text: text(f?.text) })
  })
  ipc.handle('memories:remove', (_e, factId: unknown) => { const n = id(factId); if (n !== undefined) memories.remove(n) })
  // fork: a folder's overview (overview.ts)
  ipc.handle('memories:folder', (_e, folderId: unknown) => (isId(folderId) ? memories.overview(folderId) ?? null : null))
  ipc.handle('memories:rewrite-summary', (_e, folderId: unknown) => { if (isId(folderId)) void memories.rewriteSummary(folderId) })
  ipc.handle('memories:edit-summary', (_e, folderId: unknown, words: unknown) => { const t = clip(words, 2000); if (isId(folderId) && t !== undefined) memories.editSummary(folderId, t) })
  ipc.handle('memories:folder-context', (_e, folderId: unknown, words: unknown) => { const t = clip(words, 2000); if (isId(folderId) && t !== undefined) void memories.setContext(folderId, t) })
  ipc.handle('memories:seen', (_e, folderId: unknown) => { if (isId(folderId)) memories.seen(folderId) })
  ipc.handle('memories:fresh', () => memories.fresh())
  ipc.handle('memories:decisions', () => memories.decisionLog())
  ipc.handle('memories:folder-ideas', () => memories.folderIdeas())
  ipc.handle('memories:create-idea-folder', (_e, name: unknown) => { const n = text(name, 200); return n ? memories.createIdeaFolder(n) : undefined })
  ipc.handle('memories:dismiss-idea', (_e, name: unknown) => { const n = text(name, 200); if (n) memories.dismissIdea(n) })
  ipc.handle('memories:relearn', (_e, o: { claude?: unknown }) => { void memories.relearn({ claude: o?.claude === true }) })
}
