/** Fork addition: memories (main/memories/), as the main process keeps them and the Memories page shows them. */
export const KINDS = ['me', 'person', 'project', 'decision', 'commitment', 'other'] as const
export type Kind = typeof KINDS[number]
/** where a fact came from: a meeting, an Ask thread, a note the person wrote (docs/), the person adding it in a folder's overview (fork), or the person themself (typed, or "remember …") */
export type Source = { type: 'meeting' | 'conversation' | 'note' | 'folder' | 'you'; id?: string; title: string; at: number }
export type Fact = { id: number; kind: Kind; subject: string; text: string; sources: Source[]; createdAt: number; updatedAt: number; edited: boolean
  /** fork: the newer fact (a later decision) that replaced this one; it is kept as history */
  supersededBy?: number }
export type MemoriesView = { facts: Fact[]; pending: number; relearning: boolean }
/** a kind if it is one, else undefined */
export const asKind = (k: unknown): Kind | undefined => (KINDS as readonly unknown[]).includes(k) ? k as Kind : undefined
/** where a fact the person gave came from */
export const fromYou = (): Source => ({ type: 'you', title: 'You', at: Date.now() })
/** fork: when a fact was last heard: its newest source, or when it was first kept */
export const factDate = (f: Fact) => Math.max(...f.sources.map((s) => s.at), f.createdAt)
/** fork: the newest meeting or note a fact came from (what its date links to) */
export const latestSource = (f: Fact): Source | undefined => [...f.sources].reverse().find((s) => (s.type === 'meeting' || s.type === 'note') && s.id)
/** fork: the page a source opens: a meeting's note, a note, or an Ask thread (none for "you told it") */
export const sourceRoute = (s: Source): string | undefined => !s.id ? undefined : s.type === 'meeting' || s.type === 'note' ? `/note/${s.id}` : s.type === 'folder' ? `/folder/${s.id}` : s.type === 'conversation' ? `/chat/${s.id}` : undefined
