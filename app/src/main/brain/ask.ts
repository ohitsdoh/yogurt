import type { AskStep } from '../../shared/types'
import { brainNow } from '.'

/**
 * Fork addition: telling the brain something in any Ask thread. "remember that Adam owns onboarding" keeps it at once;
 * "forget that Adam owns onboarding" takes out the fact nearest it. Everything else is a question.
 */
const REMEMBER = /^\s*(?:please\s+)?(?:remember|keep in mind|don'?t forget|note that)(?:\s+that)?[\s:,-]+([\s\S]+)$/i
const FORGET = /^\s*(?:please\s+)?forget(?:\s+that|\s+about)?[\s:,-]+([\s\S]+)$/i

export const brainRequest = (question: string): 'remember' | 'forget' | null =>
  brainNow() && REMEMBER.test(question) ? 'remember' : brainNow() && FORGET.test(question) ? 'forget' : null

/** shaped like chat.ts's ask(), so Ask runs it in place of an answer; yields what it did, once */
export async function* askBrain(_d: unknown, _meetingId: string, request: string, _history: unknown,
  o: { onStart?: () => void; onComplete?: (answer: string) => void; onStep?: (step: AskStep) => void } = {}): AsyncIterable<string> {
  const brain = brainNow()
  if (!brain) throw new Error('No brain')
  o.onStart?.()
  let reply: string
  const what = (REMEMBER.exec(request) ?? FORGET.exec(request))![1].trim().replace(/[.!]+$/, '')
  if (brainRequest(request) === 'remember') {
    await brain.remember(what.charAt(0).toUpperCase() + what.slice(1) + '.')
    reply = `Got it, I'll remember that: ${what}.`
  } else {
    const gone = await brain.forget(what)
    reply = gone ? `Forgot: ${gone.subject ? `${gone.subject}: ` : ''}${gone.text}` : "I couldn't find anything like that in what I know."
  }
  o.onComplete?.(reply)
  yield reply
}
