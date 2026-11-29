import { afterEach, expect, it, vi } from 'vitest'
import { openStore } from '../src/main/store'
import { createQueue } from '../src/main/notes/queue'
import { createFolderSuggestions } from '../src/main/folderSuggestions'

const stores: ReturnType<typeof openStore>[] = []
afterEach(() => { stores.splice(0).forEach(s => s.close()) })
function setup() {
  const store = openStore(':memory:'); stores.push(store)
  const m = store.createMeeting({ title: 'Kickoff', startedAt: Date.now(), endedAt: Date.now(), eventId: null, app: null, attendees: [], state: 'done' })
  store.setNotes(m.id, { enhanced: '## Launch\nWe agreed to ship on Monday.' })
  const f = store.createFolder('Customers')
  const chat = vi.fn(async (_prompt: string) => JSON.stringify({ folders: [{ folder: f.name, confidence: 0.9 }] }))
  const queue = createQueue({ recording: () => false, smallMac: false })
  const jobs = createFolderSuggestions({ store, queue, model: { llm: async () => ({ contextSize: 8192, count: async () => [100], chat }) }, changed: vi.fn() })
  const settled = () => vi.waitFor(() => expect(queue.busy()).toBe(false))
  const state = (folderId = f.id) => store.folderSuggestions(m.id).find(r => r.folderId === folderId)?.state ?? null
  return { store, m, f, chat, jobs, settled, state }
}
it('keeps the pick pending until confirmation, and never suggests it again after the person takes it out', async () => {
  const { store, m, f, chat, jobs, settled, state } = setup()
  jobs.schedule(m.id); jobs.schedule(m.id); await settled()
  expect(store.foldersOf(m.id)).toEqual([])
  expect(store.folderSuggestions(m.id)).toEqual([{ folderId: f.id, state: 'pending', confidence: 0.9 }])
  jobs.refresh(); await settled(); expect(chat).toHaveBeenCalledTimes(1)
  store.addToFolder(f.id, m.id)
  expect(store.foldersOf(m.id).map(x => x.id)).toEqual([f.id])
  expect(state()).toBe('accepted')
  store.removeFromFolder(f.id, m.id); jobs.refresh(); await settled()
  expect(state()).toBe('dismissed'); expect(store.foldersOf(m.id)).toEqual([])
})
it('suggests several folders, and more for a meeting already filed', async () => {
  const { store, m, f, chat, jobs, settled } = setup()
  const pricing = store.createFolder('Pricing'), hiring = store.createFolder('Hiring')
  store.addToFolder(f.id, m.id)
  chat.mockResolvedValue(JSON.stringify({ folders: [{ folder: 'Pricing', confidence: 0.8 }, { folder: 'Hiring', confidence: 0.65 }, { folder: 'Customers', confidence: 1 }] }))
  jobs.schedule(m.id); await settled()
  // only folders still open are offered to the model, and only those are kept
  expect(chat.mock.calls[0][0]).not.toContain('"Customers"')
  expect(store.pendingFolderSuggestions(m.id).map(x => x.id)).toEqual([pricing.id, hiring.id])
})
it('leaves an unsure pick unfiled', async () => {
  const { store, m, f, chat, jobs, settled } = setup()
  chat.mockResolvedValue(JSON.stringify({ folders: [{ folder: f.name, confidence: 0.5 }] }))
  jobs.schedule(m.id); await settled()
  expect(store.foldersOf(m.id)).toEqual([]); expect(store.folderSuggestions(m.id)).toEqual([])
})
it('a dismissed proposal stays dismissed after folders change', async () => {
  const { store, m, f, jobs, settled, chat, state } = setup()
  jobs.schedule(m.id); await settled()
  store.dismissFolderSuggestion(m.id, f.id)
  store.saveFolderSuggestions(m.id, [{ folderId: f.id, confidence: 1 }], 'new')
  store.renameFolder(f.id, 'Clients'); jobs.refresh(); await settled()
  // nothing left to suggest, so the model is not asked again
  expect(state()).toBe('dismissed'); expect(chat).toHaveBeenCalledTimes(1); expect(store.foldersOf(m.id)).toEqual([])
})
it('asks again about a new folder, but not about ones already decided', async () => {
  const { store, m, f, chat, jobs, settled, state } = setup()
  jobs.schedule(m.id); await settled()
  store.addToFolder(f.id, m.id)
  const other = store.createFolder('Other')
  chat.mockResolvedValue(JSON.stringify({ folders: [{ folder: 'Other', confidence: 0.7 }] }))
  jobs.refresh(); await settled()
  expect(chat).toHaveBeenCalledTimes(2)
  expect(chat.mock.calls[1][0]).not.toContain('"Customers"')
  expect(state(other.id)).toBe('pending'); expect(state()).toBe('accepted')
})
it('waits for a summary before making a suggestion', async () => {
  const { store, m, chat, jobs, settled, state } = setup()
  store.setNotes(m.id, { enhanced: null })
  jobs.schedule(m.id); await settled(); expect(chat).not.toHaveBeenCalled()
  store.setNotes(m.id, { enhanced: 'The launch is ready.' })
  jobs.schedule(m.id); await settled(); expect(chat).toHaveBeenCalledTimes(1)
  expect(state()).toBe('pending')
})
it('none is not retried on reopen, but a changed folder set permits one new attempt', async () => {
  const { store, m, f, chat, jobs, settled } = setup()
  chat.mockResolvedValue('{"folders":[]}')
  jobs.schedule(m.id); await settled(); jobs.refresh(); await settled()
  expect(chat).toHaveBeenCalledTimes(1)
  store.renameFolder(f.id, 'Clients'); jobs.refresh(); await settled()
  expect(chat).toHaveBeenCalledTimes(2)
})
it('re-asks older meetings only while they are in no folder', async () => {
  const { store, m, f, chat, jobs, settled } = setup()
  const old = store.createMeeting({ title: 'Old', startedAt: Date.now() - 90 * 864e5, endedAt: 1, eventId: null, app: null, attendees: [], state: 'done' })
  store.setNotes(old.id, { enhanced: 'Old notes.' })
  const other = store.createFolder('Other')
  store.addToFolder(other.id, old.id); store.addToFolder(other.id, m.id)
  jobs.refresh(); await settled()
  // the recent filed meeting is asked about Customers; the old filed one is not
  expect(chat).toHaveBeenCalledTimes(1)
  store.removeFromFolder(other.id, old.id); store.renameFolder(f.id, 'Clients'); jobs.refresh(); await settled()
  expect(chat.mock.calls.some(c => c[0].includes('Old notes.'))).toBe(true)
})
it('does not save a result if the person files or trashes the meeting during inference', async () => {
  for (const action of ['file', 'trash']) {
    const { store, m, f, chat, jobs, settled, state } = setup()
    chat.mockImplementation(async () => {
      if (action === 'file') store.addToFolder(f.id, m.id); else store.trashMeeting(m.id)
      return JSON.stringify({ folders: [{ folder: f.name, confidence: 1 }] })
    })
    jobs.schedule(m.id); await settled()
    expect(state()).toBeNull()
  }
})
it('separate folder jobs wait during recording and yield to questions and read-ahead', async () => {
  let recording = true
  const queue = createQueue({ recording: () => recording, smallMac: false })
  const log: string[] = []
  const a = queue.enqueue(async () => { log.push('folder-a') }, 'folder', 'a')
  const b = queue.enqueue(async () => { log.push('folder-b') }, 'folder', 'b')
  expect(log).toEqual([])
  const c = queue.enqueue(async () => { log.push('chat') }, 'chat')
  const r = queue.enqueue(async () => { log.push('read') }, 'readahead')
  recording = false; queue.recordingChanged()
  await Promise.all([a, b, c, r])
  expect(log).toEqual(['chat', 'read', 'folder-a', 'folder-b'])
})
it('interrupts a running suggestion for recording, then retries after recording ends', async () => {
  let recording = false, tries = 0
  const queue = createQueue({ recording: () => recording, smallMac: false })
  const done = queue.enqueue(signal => {
    tries++
    return tries === 1 ? new Promise<void>(resolve => signal.addEventListener('abort', () => resolve())) : Promise.resolve()
  }, 'folder', 'a')
  recording = true; queue.recordingChanged()
  await Promise.resolve(); await Promise.resolve()
  expect(tries).toBe(1)
  recording = false; queue.recordingChanged(); await done
  expect(tries).toBe(2)
})
