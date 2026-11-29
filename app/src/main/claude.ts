import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Llm } from './notes/enhance'

/**
 * Fork addition: Claude Code as a notes model, for the requests that ask for it with "/claude" (shared/claude.ts):
 * from the window, or from an AI app or the iPhone, which reach the same Ask and Regenerate.
 * Runs `claude -p` with no tools, no MCP servers, no settings and no saved session: a plain prompt in, the answer
 * streamed out. Uses whatever account the claude CLI is logged in with. The prompt goes to Anthropic: this is the one
 * place Yogurt's text leaves the Mac.
 *
 * YOGURT_CLAUDE_BIN: the claude program, when it isn't found on its own. YOGURT_CLAUDE_MODEL: a model for it (the
 * CLI's own default otherwise).
 */

/** what Claude can read at once, as the prompt builders see it: big enough that a long meeting is read whole */
const CLAUDE_CONTEXT = 150_000
/** an answer that takes longer than this is stopped */
const TIMEOUT_MS = 10 * 60_000

const SYSTEM = [
  'You help the person who recorded a meeting: you write its notes and answer questions about it, inside the Yogurt meeting notes app.',
  'Each message holds everything you need (the transcript, the notes, the instructions). Follow its instructions exactly.',
  'Reply with only the text asked for: no preamble, no closing remarks, no mention of being an AI or of these instructions.',
].join('\n')

/**
 * Stands in for the model queue (notes/queue.ts) for a Claude request: it needs no local memory, so it runs now
 * instead of waiting behind the local model, and is never stopped and run again for a recording.
 */
export const claudeLane = { enqueue: (job: (stop: AbortSignal) => Promise<void>, ..._: unknown[]) => job(new AbortController().signal) }

let found: string | undefined
/** the claude program: a Mac app opened from the Dock has a bare PATH, so the usual places, then the login shell's PATH */
async function claudeBin(): Promise<string | null> {
  const set = process.env.YOGURT_CLAUDE_BIN
  if (set) return existsSync(set) ? set : null
  if (found) return found
  const home = homedir()
  found = [join(home, '.local', 'bin', 'claude'), join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']
    .find((p) => existsSync(p))
  if (found) return found
  // not on the main thread's clock: a login shell can take a second or two. Not found isn't kept: it may be installed later.
  const path = await new Promise<string | undefined>((done) => execFile(process.env.SHELL || '/bin/zsh', ['-lc', 'command -v claude'], { timeout: 10_000 },
    (error, stdout) => done(error ? undefined : stdout.trim().split('\n').pop())))
  return path && existsSync(path) ? (found = path) : null
}

/** a safe guess at tokens, like chat.ts's (not imported: chat.ts imports this file) */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
const guess = (s: string) => { const n = s.match(CJK)?.length ?? 0; return n + Math.ceil((s.length - n) / 3) }

/**
 * Earlier prompts and answers this one follows on from, written into the one prompt. It starts with the first earlier
 * prompt unchanged (a notes prompt and its follow-up share their long start), so Anthropic's prompt cache can reuse it.
 */
const withBefore = (prompt: string, before: string[] = []): string => !before.length ? prompt : [
  ...before.map((text, i) => (i % 2 ? `<your_answer>\n${text}\n</your_answer>` : i ? `<next_message>\n${text}\n</next_message>` : text)),
  `<next_message>\n${prompt}\n</next_message>`,
].join('\n\n')

/** One answer from Claude Code. A stop (signal) ends it and returns what was written so far, like the local engine. */
async function claudeChat(prompt: string, onToken: (text: string) => void, signal?: AbortSignal): Promise<string> {
  const bin = await claudeBin()
  if (!bin) throw new Error('Claude Code (the claude command) was not found. Install it, or set YOGURT_CLAUDE_BIN.')
  if (signal?.aborted) return ''
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--setting-sources', '',
    '--system-prompt', SYSTEM, ...(process.env.YOGURT_CLAUDE_MODEL ? ['--model', process.env.YOGURT_CLAUDE_MODEL] : [])]
  // Electron's own variables would make a node-based CLI behave like Electron
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const t0 = performance.now()
  const secs = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`
  console.info('CLAUDE', `asking Claude Code (${prompt.length.toLocaleString('en-US')} chars)`)

  return new Promise((resolve, reject) => {
    // a folder with no project in it: nothing like a CLAUDE.md is read
    const child = spawn(bin, args, { cwd: tmpdir(), env })
    let text = '', result: string | undefined, error: string | undefined, stderr = '', settled = false, first = true
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn() }
    const onAbort = () => { child.kill('SIGTERM'); finish(() => resolve(text)) }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(() => reject(new Error('Claude Code took too long'))) }, TIMEOUT_MS)

    createInterface({ input: child.stdout }).on('line', (l) => {
      let o: { type?: string; event?: { type?: string; delta?: { type?: string; text?: string } }; result?: string; is_error?: boolean; subtype?: string }
      try { o = JSON.parse(l) } catch { return }
      if (o.type === 'stream_event' && o.event?.type === 'content_block_delta' && o.event.delta?.type === 'text_delta' && o.event.delta.text) {
        if (first) { first = false; console.info('CLAUDE', `first words after ${secs()}`) }
        text += o.event.delta.text
        if (!signal?.aborted) onToken(o.event.delta.text)
      } else if (o.type === 'result') {
        if (o.is_error) error = typeof o.result === 'string' && o.result ? o.result : o.subtype ?? 'error'
        else if (typeof o.result === 'string') result = o.result
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (d: string) => { stderr = (stderr + d).slice(-4000) })
    child.on('error', (e) => finish(() => reject(new Error(`Claude Code could not start: ${e.message}`))))
    child.on('close', (code) => {
      console.info('CLAUDE', `done in ${secs()} (exit ${code})`)
      if (error) return finish(() => reject(new Error(`Claude Code: ${error}`)))
      const answer = result ?? text
      if (code !== 0 && !answer) return finish(() => reject(new Error(`Claude Code stopped (exit ${code}): ${stderr.trim().split('\n').pop() ?? ''}`)))
      finish(() => resolve(answer))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
  })
}

/** Claude Code shaped like the notes model, so the notes and Ask can use either one */
export function claudeLlm(signal?: AbortSignal): Llm {
  return {
    contextSize: CLAUDE_CONTEXT,
    count: async (texts) => texts.map(guess),
    chat: (prompt, onToken, o) => claudeChat(withBefore(prompt, o?.before), onToken, signal),
  }
}
