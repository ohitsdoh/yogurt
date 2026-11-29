/** Fork addition: the brain's facts (main/brain/), as the main process keeps them and the Brain page shows them. */
export const KINDS = ['me', 'person', 'project', 'decision', 'commitment', 'other'] as const
export type Kind = typeof KINDS[number]
/** where a fact came from: a meeting, an Ask thread, or the person themself (typed, or "remember …") */
export type Source = { type: 'meeting' | 'conversation' | 'you'; id?: string; title: string; at: number }
export type Fact = { id: number; kind: Kind; subject: string; text: string; sources: Source[]; createdAt: number; updatedAt: number; edited: boolean }
export type BrainView = { facts: Fact[]; pending: number; relearning: boolean }
/** a kind if it is one, else undefined */
export const asKind = (k: unknown): Kind | undefined => (KINDS as readonly unknown[]).includes(k) ? k as Kind : undefined
/** where a fact the person gave came from */
export const fromYou = (): Source => ({ type: 'you', title: 'You', at: Date.now() })
