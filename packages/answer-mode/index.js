// Host half of dsh-answer-mode. One global answer style for every chat (Auto, Short, Medium, Explain),
// picked from a chip in the composer (lib/client.js) and kept in ~/.dsh/answer-mode.json so the desktop
// app and phone share it.
//
// Each new turn of a root agent gets one small plugin-sourced "snapshot" user message with the mode
// (the same mechanism dsh-time-context uses). It is appended when the turn starts, so answers already
// given never change; a regenerated answer starts a fresh step and picks up the mode in force then.
// A later snapshot supersedes an earlier one, so switching modes mid-chat just works.
//   GET  /plugins/dsh-answer-mode/mode           -> { mode, modes }
//   POST /plugins/dsh-answer-mode/mode  { mode } -> { mode, modes }
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-answer-mode'
export const inject = ['agents']

const PLUGIN = 'answer-mode'
const REV = 2 // bump with host changes: GET shows which code the running app loaded
const BASE = '/plugins/dsh-answer-mode'
const FILE = join(homedir(), '.dsh/answer-mode.json')

const RULES = {
  short: 'Answer-length mode: SHORT. The user is tired. Give the answer only: at most 3 short sentences or 5 '
    + 'bullets, no preamble, no recap, no option lists, no explanations unless asked. If a decision is needed, ask one '
    + 'yes/no question. Code, commands and tool work are unaffected; only your written reply is short.',
  medium: 'Answer-length mode: MEDIUM. Give a direct answer first, then only the key reasoning, caveats and next step. '
    + 'Aim for a short paragraph or a compact table/bullets (roughly 80-200 words). Skip background the user already knows.',
  explain: 'Answer-length mode: EXPLAIN. The user wants to understand, not just get the result. Think it through carefully, '
    + 'then teach: start with the one-line answer, then explain step by step why it works, define terms on first use, '
    + 'use a concrete example or analogy, call out common pitfalls, and end with a short recap. Length follows the topic; '
    + 'clarity beats brevity here.',
  auto: 'Answer-length mode: AUTO. Any earlier answer-length mode no longer applies; choose length and depth with your normal judgment.',
}
const MODES = ['auto', 'short', 'medium', 'explain']

function load() {
  try {
    const mode = JSON.parse(readFileSync(FILE, 'utf8')).mode
    return MODES.includes(mode) ? mode : 'auto'
  } catch {
    return 'auto'
  }
}
function save(mode) {
  mkdirSync(dirname(FILE), { recursive: true })
  const tmp = `${FILE}.tmp`
  writeFileSync(tmp, JSON.stringify({ mode, changedAt: new Date().toISOString() }) + '\n')
  renameSync(tmp, FILE)
}

// the mode named by this plugin's latest injection in the session, if any
function lastInjected(agent) {
  for (const event of [...(agent.session?.events ?? [])].reverse()) {
    const source = event.type === 'user/message' ? event.data?.source : undefined
    if (source?.kind === PLUGIN) {
      const text = source.sections?.[0]?.text
      return MODES.find((m) => RULES[m] === text) ?? 'unknown'
    }
  }
  return undefined
}

const freeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) freeze(v)
  }
  return value
}
function modeMessage(mode) {
  const text = RULES[mode]
  return freeze({
    id: crypto.randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: PLUGIN, form: 'snapshot', sections: [{ name: PLUGIN, text }] },
  })
}

function reply(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
async function readJson(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 4096) throw Object.assign(new Error('body too large'), { status: 413 })
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

export function apply(ctx) {
  let mode = load()

  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || step !== 1) return decision
    // only the chat you talk to; subagents keep their own brief
    if ((agent.session?.header?.delegationDepth ?? 0) !== 0) return decision
    mode = load() // the file is the truth: another process or a hand edit may have changed it
    if (mode === 'auto') {
      const previous = lastInjected(agent)
      if (previous === undefined || previous === 'auto') return decision
    }
    return { kind: 'enter', messages: [...decision.messages, modeMessage(mode)] }
  }, { prepend: true })

  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => web.webServer.register({
      kind: 'exact',
      path: `${BASE}/mode`,
      handler: async (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, { error: 'unauthorized' })
        try {
          if (req.method === 'POST') {
            const next = String((await readJson(req)).mode ?? '')
            if (!MODES.includes(next)) return reply(res, 400, { error: `mode must be one of ${MODES.join(', ')}` })
            save(next)
            mode = next
          } else if (req.method === 'GET') {
            mode = load()
          } else {
            return reply(res, 405, { error: 'GET or POST' })
          }
          reply(res, 200, { mode, modes: MODES, rev: REV })
        } catch (error) {
          reply(res, error.status ?? 500, { error: String(error?.message ?? error) })
        }
      },
    }), 'dsh-answer-mode: mode route')
  })
}
