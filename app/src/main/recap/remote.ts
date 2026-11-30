import { spawn } from 'node:child_process'
import { COLLECT_PY } from './collect'

/**
 * Fork addition: the daily recap's two trips to the work machine, over the person's own ssh (their ~/.ssh/config, keys
 * and agent; BatchMode, so it fails instead of waiting for a password nobody is there to type):
 * - sessions: its Claude Code sessions since a time, condensed (collect.ts);
 * - write: the recap prompt to the claude there, which answers on the account it is logged in with. No tools, no MCP
 *   servers, no settings, and no saved session, so the recap itself never shows up in the next one.
 * Each trip's input goes on stdin, so nothing from a meeting is ever part of a command line.
 */

const SESSIONS_MS = 60_000
const WRITE_MS = 10 * 60_000
const HOST = /^[A-Za-z0-9._@-]{1,253}$/

export const validHost = (host: string): boolean => HOST.test(host) && !host.startsWith('-')

function ssh(host: string, command: string, input: string, timeoutMs: number): Promise<string> {
  if (!validHost(host)) return Promise.reject(new Error(`Not a host name: ${host}`))
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30', '--', host, command], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = '', done = false
    const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); fn() } }
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(() => reject(new Error(`${host} took too long`))) }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err = (err + d).slice(-4000) })
    child.on('error', (e) => finish(() => reject(new Error(`ssh could not start: ${e.message}`))))
    child.on('close', (code) => finish(() => code === 0 ? resolve(out)
      : reject(new Error(code === 255 ? `Could not reach ${host}: ${err.trim().split('\n').pop() ?? ''}` : `${host}: exit ${code}: ${err.trim().split('\n').pop() ?? ''}`))))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/** the work machine's Claude Code sessions since `since` (ms), as Markdown */
export const remoteSessions = (host: string, since: number): Promise<string> =>
  ssh(host, `python3 - ${Math.floor(since)} 120000`, COLLECT_PY, SESSIONS_MS)

/** the work machine's claude, asked the prompt; its answer */
export async function remoteWrite(host: string, prompt: string): Promise<string> {
  const answer = await ssh(host, [
    'cd /tmp && PATH="$HOME/.local/bin:$HOME/.claude/local:$PATH"',
    "claude -p --output-format text --tools '' --strict-mcp-config --setting-sources '' --no-session-persistence --disable-slash-commands",
  ].join(' '), prompt, WRITE_MS)
  if (!answer.trim()) throw new Error('Claude wrote nothing')
  return answer.trim()
}
