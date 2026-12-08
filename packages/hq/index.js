// dsh-hq: one HQ chat that opens a separate chat per big topic, tracks them, reads them and talks to them.
//
// Host half: six tools every agent sees (hq_open_chat, hq_track_chat, hq_list_chats, hq_read_chat,
// hq_message_chat, hq_set_hq), a small JSON index at ~/.dsh/hq/state.json, and routes the sidebar
// markers use (/plugins/dsh-hq/state, /mark, /track, /recolor). Chats are created through the Web session controller
// the same way the shipped schedule plugin opens "new conversation" deliveries.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-hq'
export const inject = ['tools', 'systemPrompt']

const BASE = '/plugins/dsh-hq'
const HQ_DIR = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'hq')
const STATE_FILE = join(HQ_DIR, 'state.json')
const TEXT_OUTPUT = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }

// Topic-chat colors: distinct on both light and dark sidebars. Gold stays reserved for HQ.
export const PALETTE = ['#e5484d', '#3e9bf5', '#30a46c', '#8e4ec6', '#f76b15', '#12a594', '#d6409f', '#6e56cf', '#ad7f58', '#0090ff']
const colorFor = id => PALETTE[createHash('sha1').update(String(id)).digest()[0] % PALETTE.length]

/** Least-used value of a pool among existing chats (ties keep pool order), so siblings look different. */
const leastUsed = (pool, used) => [...pool].sort((a, b) => used.filter(u => u === a).length - used.filter(u => u === b).length)[0]

const RECYCLE_MS = 3 * 86_400_000

/** A chat is done when its last reply ended "STATUS: done" or it was archived. */
const isDone = chat => chat.status === 'done' || chat.status === 'archived'

/** Done and untouched for 3 days: its number may go to a new chat. */
const recyclable = (chat, now) => isDone(chat) && now - (chat.lastActivity ?? Date.parse(chat.createdAt)) > RECYCLE_MS

/**
 * Smallest number not held by a chat that still needs it. A number held by a recyclable chat is taken
 * over: that chat is retired (keeps its entry, loses its badge), so "#3" names exactly one live chat.
 */
export function takeNumber(state, forChat, now = Date.now()) {
  const holders = new Map()
  for (const c of Object.values(state.chats)) if (c !== forChat && c.number) holders.set(c.number, c)
  for (let n = 1; ; n++) {
    const holder = holders.get(n)
    if (!holder) return n
    if (recyclable(holder, now)) {
      holder.number = null
      holder.retired = true
      return n
    }
  }
}

/** Give every chat a color and a number, persisting picks for chats opened before this existed. */
function assignLooks(state) {
  let changed = false
  const chats = Object.values(state.chats).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  for (const chat of chats) {
    const others = chats.filter(c => c !== chat)
    if (!chat.color) { chat.color = leastUsed(PALETTE, others.map(c => c.color)); changed = true }
    if (!chat.number && !chat.retired) { chat.number = takeNumber(state, chat); changed = true }
    if ('animal' in chat) { delete chat.animal; changed = true }
  }
  if ('nextNumber' in state) { delete state.nextNumber; changed = true }
  return changed
}

/** Last "STATUS: done|blocked|waiting" line in a reply, or undefined. */
function statusIn(text) {
  const all = [...String(text).matchAll(/STATUS:\s*\**\s*(done|blocked|waiting)\b/gi)]
  return all.length ? all[all.length - 1][1].toLowerCase() : undefined
}

/**
 * Enforce a tool's parameter schema at runtime: unknown keys, missing required keys, wrong types and empty
 * required strings all throw an error that names the expected params.
 */
export function checkArgs(tool, schema, args) {
  const props = schema?.properties ?? {}
  const required = schema?.required ?? []
  const expected = Object.keys(props).map(k => (required.includes(k) ? `${k} (required)` : k)).join(', ') || 'none'
  const fail = msg => { throw new Error(`${tool}: ${msg}. Expected params: ${expected}.`) }
  if (args == null) args = {}
  if (typeof args !== 'object' || Array.isArray(args)) fail('arguments must be an object')
  const unknown = Object.keys(args).filter(k => !(k in props))
  if (unknown.length) fail(`unknown param${unknown.length > 1 ? 's' : ''} ${unknown.map(k => `"${k}"`).join(', ')}`)
  for (const key of required) if (args[key] === undefined || args[key] === null) fail(`missing required param "${key}"`)
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue
    const type = props[key].type
    const ok = type === 'integer' ? Number.isInteger(value) : type === undefined || typeof value === type
    if (!ok) fail(`param "${key}" must be a ${type}, got ${typeof value}`)
    if (type === 'string' && required.includes(key) && !value.trim()) fail(`param "${key}" must be non-empty`)
  }
  return args
}

// ---------- state ----------

async function load() {
  try {
    const raw = JSON.parse(await readFile(STATE_FILE, 'utf8'))
    return { hq: raw.hq ?? null, chats: raw.chats ?? {} }
  } catch {
    return { hq: null, chats: {} }
  }
}

let writing = Promise.resolve()
function save(state) {
  writing = writing.then(async () => {
    await mkdir(dirname(STATE_FILE), { recursive: true })
    const tmp = `${STATE_FILE}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(state, null, 2))
    await rename(tmp, STATE_FILE)
  })
  return writing
}

async function update(change) {
  const state = await load()
  change(state)
  await save(state)
  return state
}

// ---------- session helpers ----------

const sessionIdOf = exec => exec?.agent?.id ?? exec?.agent?.session?.id

function controllerOf(ctx) {
  const controller = ctx.get('sessionController')
  if (!controller) throw new Error('dsh-hq: no session controller in this deployment (needs the Web GUI host)')
  return controller
}

function cwdOf(ctx, exec) {
  try {
    const wd = ctx.get('workingDirectory')
    if (wd && exec?.agent?.session) return wd.get(exec.agent.session)
  } catch {}
  return undefined
}

function presetOf(ctx, exec) {
  try {
    return ctx.get('agentPresets')?.presetForSession(exec.agent.session) ?? undefined
  } catch {
    return undefined
  }
}

function resolveChatId(state, ref) {
  const key = String(ref ?? '').trim()
  if (!key) throw new Error('chat id or title is required')
  if (state.chats[key]) return key
  const num = /^#?(\d+)$/.exec(key)
  if (num) {
    const hit = Object.entries(state.chats).find(([, c]) => c.number === Number(num[1]))
    if (hit) return hit[0]
    throw new Error(`no HQ chat #${num[1]}; call hq_list_chats`)
  }
  if (state.chats[`session-${key}`]) return `session-${key}`
  const lower = key.toLowerCase()
  const hits = Object.entries(state.chats).filter(([id, c]) => id.includes(key) || c.title.toLowerCase().includes(lower))
  if (hits.length === 1) return hits[0][0]
  if (hits.length > 1) throw new Error(`"${key}" matches ${hits.length} chats: ${hits.map(([id, c]) => `${c.title} (${id})`).join(', ')}`)
  if (key.startsWith('session-')) return key // an untracked chat id is still addressable
  throw new Error(`no HQ chat matches "${key}"; call hq_list_chats`)
}

// Pull readable text out of one session record without depending on exact event schemas.
function textOf(value, depth = 0, out = []) {
  if (depth > 6 || value == null) return out
  if (typeof value === 'string') return out
  if (Array.isArray(value)) {
    for (const item of value) textOf(item, depth + 1, out)
    return out
  }
  if (typeof value === 'object') {
    if (value.type === 'text' && typeof value.text === 'string') out.push(value.text)
    else if (value.type === 'thinking' || value.type === 'reasoning') return out
    else for (const [k, v] of Object.entries(value)) if (k !== 'signature' && k !== 'thinking') textOf(v, depth + 1, out)
  }
  return out
}

function roleOf(record) {
  const t = String(record.type ?? '')
  if (/^user\//.test(t) || /user/.test(t) && /message/.test(t)) return 'user'
  if (/assistant/.test(t) && /message/.test(t)) return 'assistant'
  if (/tool/.test(t) && /(call|use)/.test(t)) return 'tool'
  return null
}

// ---------- prompts ----------

const PROMPT = `HQ CHATS (dsh-hq)
The user works through one pinned HQ chat that holds the whole picture, plus one separate chat per big topic.
- If this chat is HQ (hq_list_chats marks it): keep the overview. For any big or long-running topic, open a dedicated chat with hq_open_chat (clear title, short plain brief: goal, repo/cwd, constraints, done-when, key facts; bullets, no essays). The user reads and talks in topic chats directly, so the brief must not make them verbose. Small questions you answer yourself. Before opening, check hq_list_chats so the same topic is not opened twice; continue an existing chat with hq_message_chat instead.
- When the user wants a chat they started themselves tracked by HQ, attach it with hq_track_chat (untrack=true to detach). They can also do it from the sidebar row menu.
- When the user is lost or asks "where are we", call hq_list_chats, then hq_read_chat on the relevant chats, and answer with a short status table.
- Topic chats use the subagent tool for independent side work inside themselves.
- Speaking for the user: HQ may instruct topic chats freely. Anything that reaches a human (ClickUp, email, iMessage, team posts) stays a draft for their approval.`

const BRIEF_FOOTER = hq => `

---
Opened by HQ${hq ? ` (${hq})` : ''} via dsh-hq. Work this topic end to end in this chat; use the subagent tool for independent side tasks. Ask the user directly here when you need a decision.

How to reply (the user reads this chat themselves): keep it simple and short. Answer first, plain words, a small table when comparing things, no long explanations or option menus unless they ask. Do not copy the tone or length of this brief.

When you finish or get blocked, end your reply with one line: "STATUS: <done|blocked|waiting> — <one sentence>". HQ reads that line.`

// ---------- plugin ----------

export function apply(ctx) {
  ctx.effect(() => ctx.systemPrompt.section({ name: 'dsh-hq', order: 880, text: PROMPT }), 'dsh-hq: prompt section')

  // The host does not enforce the JSON schema, so validate here: a wrong param name used to turn into the
  // string "undefined" and get delivered (hq_message_chat with `message` instead of `text`).
  const register = def => ctx.effect(() => ctx.tools.register({
    ...def,
    execute: (args, exec) => def.execute(checkArgs(def.name, def.parameters, args), exec),
  }), `dsh-hq: ${def.name}`)

  // ---------- live status: running/idle from the session list, done/blocked/waiting from the last reply ----------
  const seen = new Map() // sessionId -> updatedAt whose last reply was already parsed
  let refreshing
  let refreshedAt = 0

  async function lastReplyStatus(sessionId, signal) {
    const page = await controllerOf(ctx).events({ address: { kind: 'session', sessionId }, maxMessages: 4 }, signal)
    for (const entry of [...(page.records ?? [])].reverse()) {
      const record = entry?.event ?? entry
      if (roleOf(record) !== 'assistant') continue
      const text = textOf(record.data?.message ?? record.data).join('\n')
      if (text.trim()) return statusIn(text) ?? null
    }
    return null
  }

  /** Refresh running, activity and STATUS for every tracked chat; at most once per 5 s, shared by callers. */
  function refreshStatuses() {
    if (refreshing) return refreshing
    if (Date.now() - refreshedAt < 5_000) return Promise.resolve(new Map())
    refreshing = (async () => {
      const signal = AbortSignal.timeout(15_000)
      const live = new Map()
      try {
        const { items } = await controllerOf(ctx).list({}, signal)
        for (const i of items) live.set(i.sessionId, i)
      } catch {
        return live
      }
      const archived = new Set(ctx.get('workspaceRegistry')?.archivedSessionIds ?? [])
      const state = await load()
      const parsed = new Map()
      await Promise.all(Object.keys(state.chats).map(async (id) => {
        const item = live.get(id)
        if (archived.has(id)) return parsed.set(id, { status: 'archived', lastActivity: item?.updatedAt })
        if (!item || item.running || seen.get(id) === item.updatedAt) return
        try {
          parsed.set(id, { status: await lastReplyStatus(id, signal), lastActivity: item.updatedAt })
          seen.set(id, item.updatedAt)
        } catch {}
      }))
      // Running chats are never done, whatever their previous reply said.
      for (const [id, item] of live) if (state.chats[id] && item.running) parsed.set(id, { status: 'running', lastActivity: item.updatedAt })
      const dirty = [...parsed].some(([id, p]) => state.chats[id]?.status !== p.status || (p.lastActivity && state.chats[id]?.lastActivity !== p.lastActivity))
      if (dirty) {
        await update((s) => {
          for (const [id, p] of parsed) {
            if (!s.chats[id]) continue
            s.chats[id].status = p.status
            if (p.lastActivity) s.chats[id].lastActivity = p.lastActivity
          }
        })
      }
      return live
    })().finally(() => {
      refreshing = undefined
      refreshedAt = Date.now()
    })
    return refreshing
  }

  register({
    name: 'hq_open_chat',
    description: 'Open a NEW top-level chat in the sidebar for one big topic, start it with a self-contained brief, and track it in the HQ index. Use for large or long-running work that deserves its own conversation; the new chat can use subagents itself. Returns the new chat id.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'brief'],
      properties: {
        title: { type: 'string', description: 'Short sidebar title: action + object, e.g. "Patroni failover runbook".' },
        brief: { type: 'string', description: 'Short, plain, self-contained first message (bullets): goal, repo/cwd, constraints, done-when, key facts. The new chat has none of this conversation. The user will read it, so no walls of text.' },
        cwd: { type: 'string', description: 'Absolute working directory for the chat; defaults to this chat\'s directory. It joins the matching sidebar workspace.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const controller = controllerOf(ctx)
      const title = args.title.trim().slice(0, 80) // checkArgs guarantees non-empty strings
      const brief = args.brief.trim()
      const cwd = args.cwd?.trim() || cwdOf(ctx, exec)
      const callerId = sessionIdOf(exec)
      const preset = presetOf(ctx, exec)
      let request = cwd ? { cwd } : {}
      try {
        const ws = cwd ? await ctx.get('workspaceRegistry')?.resolveByPath(cwd) : undefined
        if (ws?.id) request = { workspaceId: ws.id }
      } catch {}
      if (preset) request.agentPreset = preset
      const { sessionId } = await controller.create(request)
      try {
        await controller.rename({ sessionId, title })
      } catch (error) {
        ctx.logger?.warn?.(`dsh-hq: could not title ${sessionId}: ${error}`)
      }
      await refreshStatuses().catch(() => {}) // fresh done/activity so a 3-day-done chat's number can be reused
      const state = await load()
      const hqId = state.hq ?? callerId
      const saved = await update((s) => {
        s.chats[sessionId] = { title, cwd: cwd ?? null, openedBy: callerId ?? null, createdAt: new Date().toISOString(), brief: brief.slice(0, 400) }
        assignLooks(s)
      })
      await controller.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: brief + BRIEF_FOOTER(hqId) }],
      }, exec?.signal ?? new AbortController().signal)
      return `Opened chat #${saved.chats[sessionId].number} "${title}" (${sessionId})${cwd ? ` in ${cwd}` : ''}. It is working on the brief now; check it with hq_read_chat.`
    },
  })

  /**
   * Attach an existing chat (one HQ did not open) to the index, or detach it. Detaching only drops the
   * index entry; the chat itself is untouched.
   */
  async function track(sessionId, { title, note, untrack, by } = {}) {
    if (typeof sessionId !== 'string' || !sessionId.startsWith('session-')) throw Object.assign(new Error('bad sessionId'), { status: 400 })
    const state = await load()
    if (sessionId === state.hq) throw Object.assign(new Error('that is the HQ chat itself'), { status: 400 })
    if (untrack) {
      if (!state.chats[sessionId]) return { tracked: false, changed: false }
      await update((s) => { delete s.chats[sessionId] })
      return { tracked: false, changed: true, title: state.chats[sessionId].title }
    }
    if (state.chats[sessionId]) {
      const saved = await update((s) => {
        if (title) s.chats[sessionId].title = title
        if (note) s.chats[sessionId].brief = note.slice(0, 400)
      })
      return { tracked: true, changed: Boolean(title || note), chat: saved.chats[sessionId] }
    }
    const { items } = await controllerOf(ctx).list({}, AbortSignal.timeout(15_000))
    const item = items.find(i => i.sessionId === sessionId)
    if (!item) throw Object.assign(new Error(`no chat ${sessionId}`), { status: 404 })
    await refreshStatuses().catch(() => {}) // lets a 3-day-done chat give up its number
    const saved = await update((s) => {
      s.chats[sessionId] = {
        title: (title || item.title || sessionId).slice(0, 80),
        cwd: item.cwd ?? null,
        openedBy: by ?? null,
        attached: true,
        createdAt: new Date().toISOString(),
        lastActivity: item.updatedAt,
        brief: (note ?? '').slice(0, 400),
      }
      assignLooks(s)
    })
    seen.delete(sessionId) // read its last reply on the next refresh
    return { tracked: true, changed: true, chat: saved.chats[sessionId] }
  }

  register({
    name: 'hq_track_chat',
    description: 'Attach an existing chat that HQ did not open (the user started it themselves) so HQ tracks it: it gets a number and badge, shows in hq_list_chats, and works with hq_read_chat / hq_message_chat. untrack=true detaches it (the chat itself is untouched). The user can also do this from the sidebar row menu ("Track in HQ").',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['chat'],
      properties: {
        chat: { type: 'string', description: 'Chat id (session-...), or for untrack also a number ("#3") or unique title part.' },
        title: { type: 'string', description: 'Optional title for the HQ index; defaults to the chat\'s sidebar title.' },
        note: { type: 'string', description: 'Optional one-line note on what the chat is about (shown in the hover card).' },
        untrack: { type: 'boolean', description: 'Detach the chat from HQ instead.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const state = await load()
      const ref = args.chat.trim()
      const sessionId = args.untrack || !ref.startsWith('session-') ? resolveChatId(state, ref) : ref
      const result = await track(sessionId, { title: args.title?.trim(), note: args.note?.trim(), untrack: args.untrack, by: sessionIdOf(exec) })
      if (args.untrack) return result.changed ? `Detached "${result.title}" (${sessionId}) from HQ.` : `${sessionId} was not tracked.`
      const c = result.chat
      return `Tracking chat #${c.number} "${c.title}" (${sessionId}). It has no STATUS-line habit, so its status shows running/idle unless it ends a reply with "STATUS: done|blocked|waiting"; tell it via hq_message_chat if you want that.`
    },
  })

  register({
    name: 'hq_list_chats',
    description: 'List the topic chats HQ opened, newest first, with running/idle state and last activity, plus which chat is HQ. Call before opening a chat (avoid duplicates) and whenever the user asks where things stand.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      refreshedAt = 0 // a tool call always wants fresh status
      await refreshStatuses().catch(() => {})
      const state = await load()
      const ids = Object.keys(state.chats)
      const here = sessionIdOf(exec)
      const header = `HQ chat: ${state.hq ?? '(none set; use hq_set_hq)'}${state.hq && state.hq === here ? '  <- this chat' : ''}`
      if (ids.length === 0) return `${header}\nNo topic chats yet.`
      const rows = ids
        .map(id => ({ id, ...state.chats[id] }))
        .filter(c => !c.retired)
        .sort((a, b) => (b.lastActivity ?? Date.parse(b.createdAt)) - (a.lastActivity ?? Date.parse(a.createdAt)))
        .map((c) => {
          const status = c.status ?? 'idle (no STATUS line yet)'
          const last = new Date(c.lastActivity ?? Date.parse(c.createdAt)).toISOString().slice(0, 16).replace('T', ' ')
          return `| #${c.number ?? '?'} | ${c.title} | ${status} | ${last} UTC | ${c.id} |`
        })
      const retired = ids.filter(id => state.chats[id].retired).length
      return `${header}\n\n| # | Chat | Status | Last activity | Id |\n|---|---|---|---|---|\n${rows.join('\n')}\n\n`
        + `Status: running, or the chat's last STATUS line (done / blocked / waiting), or archived. Done chats show a gray number in the sidebar; after 3 idle days their number is reused.`
        + `${retired ? ` ${retired} older done chat(s) gave up their numbers and are hidden here.` : ''}\nRefer to chats by number (e.g. "#3"); the user sees these numbers in the sidebar.`
    },
  })

  register({
    name: 'hq_read_chat',
    description: 'Read the recent conversation of one chat (by id or a unique part of its title): user and assistant messages, newest last. Use to report status or catch up before messaging it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['chat'],
      properties: {
        chat: { type: 'string', description: 'Chat number ("#3"), chat id (session-...), or a unique part of its title.' },
        max_messages: { type: 'integer', minimum: 1, maximum: 80, description: 'How many recent messages to read; default 16.' },
        max_chars: { type: 'integer', minimum: 500, maximum: 60000, description: 'Output cap; default 12000.' },
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const state = await load()
      const sessionId = resolveChatId(state, args.chat)
      const max = args.max_messages ?? 16
      const cap = args.max_chars ?? 12000
      const page = await controllerOf(ctx).events(
        { address: { kind: 'session', sessionId }, maxMessages: max },
        exec?.signal ?? new AbortController().signal,
      )
      const lines = []
      let toolOnly = 0 // assistant steps with no text (only tool calls); they still use up max_messages
      for (const entry of page.records ?? []) {
        const record = entry?.event ?? entry // history records are { type: 'event', event: { type, data } }
        // A turn that died (error, abort) leaves no final reply; say so instead of showing a stray mid-turn line.
        if (record.type === 'turn/end' && record.data?.reason?.kind && record.data.reason.kind !== 'completed') {
          const r = record.data.reason
          const why = r.kind === 'error' ? `: ${String(r.error?.message ?? '').slice(0, 200)}` : r.reason?.kind ? ` by ${r.reason.kind}` : ''
          lines.push(`### turn ${record.data.turn ?? '?'} ended: ${r.kind}${why}`)
          continue
        }
        const role = roleOf(record)
        if (!role || role === 'tool') continue
        const text = textOf(role === 'assistant' ? record.data?.message ?? record.data : record.data).join('\n').trim()
        if (!text && role === 'assistant') toolOnly++
        // Skip harness-injected context (workspace instructions, skill catalog, clock lines).
        if (!text || (role === 'user' && /^(<system-reminder>|Time sampled while preparing)/.test(text))) continue
        lines.push(`### ${role}\n${text.length > 3000 ? `${text.slice(0, 1400)}\n…\n${text.slice(-1400)}` : text}`)
      }
      const title = state.chats[sessionId]?.title ?? sessionId
      let body = lines.join('\n\n')
      if (body.length > cap) body = `…(earlier text cut)\n${body.slice(-cap)}`
      const skipped = toolOnly ? `, ${toolOnly} tool-only step(s) hidden` : ''
      const older = page.hasMore ? `, older history exists (raise max_messages to see the brief / earlier turns)` : ''
      return `Chat "${title}" (${sessionId}), last ${lines.length} item(s)${skipped}${older}:\n\n${body || '(no messages yet)'}`
    },
  })

  register({
    name: 'hq_message_chat',
    description: 'Send a message into another chat (by id or unique title part) as if typed there; it queues behind any running turn and wakes an idle chat. Use to steer topic chats on the user\'s behalf. Never use it to make a chat contact a human without the user\'s approval.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['chat', 'text'],
      properties: {
        chat: { type: 'string', description: 'Chat number ("#3"), chat id (session-...), or a unique part of its title.' },
        text: { type: 'string', description: 'Message to deliver.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const state = await load()
      const sessionId = resolveChatId(state, args.chat)
      if (sessionId === sessionIdOf(exec)) throw new Error('that is this chat; just answer here')
      const text = args.text.trim() // checkArgs guarantees a non-empty string
      // Label the real sender: HQ, a numbered topic chat, or some other chat (e.g. a side chat doing setup).
      const from = sessionIdOf(exec)
      const label = from && from === state.hq
        ? 'from HQ'
        : state.chats[from]?.number ? `from chat #${state.chats[from].number}` : 'from another chat'
      await controllerOf(ctx).prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: `[${label}] ${text}` }],
      }, exec?.signal ?? new AbortController().signal)
      return `Delivered to "${state.chats[sessionId]?.title ?? sessionId}".`
    },
  })

  register({
    name: 'hq_set_hq',
    description: 'Mark a chat as HQ (default: this chat), or clear HQ with clear=true. The HQ chat gets a gold marker in the sidebar.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        chat: { type: 'string', description: 'Chat id; defaults to the calling chat.' },
        clear: { type: 'boolean', description: 'Clear the HQ marker instead.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const id = args.clear ? null : (args.chat?.trim() || sessionIdOf(exec))
      if (!args.clear && !id) throw new Error('could not resolve the calling chat id')
      await update((s) => { s.hq = id })
      return id ? `HQ is now ${id}.` : 'HQ cleared.'
    },
  })

  // ---------- routes for the sidebar markers ----------
  ctx.inject(['webServer', 'connection'], (web) => {
    const reply = (res, status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const readJson = req => new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', (c) => { size += c.length; if (size > 64 * 1024) reject(new Error('too large')); else chunks.push(c) })
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (e) { reject(e) } })
      req.on('error', reject)
    })
    const route = (path, handler) => web.effect(() => web.webServer.register({
      kind: 'exact',
      path: `${BASE}/${path}`,
      handler: async (req, res) => {
        const rejection = web.connection.requestRejection(req)
        if (rejection) return reply(res, rejection, { error: 'unauthorized' })
        try {
          reply(res, 200, await handler(req))
        } catch (error) {
          reply(res, error.status ?? 500, { error: String(error?.message ?? error) })
        }
      },
    }), `dsh-hq: ${path} route`)

    route('state', async () => {
      await refreshStatuses().catch(() => {}) // throttled to once per 5 s across all page polls
      const s = await load()
      if (assignLooks(s)) await save(s)
      return {
        hq: s.hq,
        chats: Object.fromEntries(Object.entries(s.chats).filter(([, c]) => !c.retired).map(([id, c]) => [id, {
          title: c.title,
          brief: c.brief?.slice(0, 160) ?? '',
          color: c.color ?? colorFor(id),
          number: c.number ?? null,
          status: c.status ?? null,
          done: isDone(c),
          attached: Boolean(c.attached),
        }])),
      }
    })

    // POST { sessionId } -> give a topic chat the next color in the palette.
    route('recolor', async (req) => {
      if (req.method !== 'POST') throw Object.assign(new Error('POST only'), { status: 405 })
      const { sessionId } = await readJson(req)
      const s = await update((st) => {
        const chat = st.chats[sessionId]
        if (!chat) throw Object.assign(new Error('not an HQ topic chat'), { status: 404 })
        chat.color = PALETTE[(PALETTE.indexOf(chat.color) + 1) % PALETTE.length]
      })
      return { color: s.chats[sessionId].color }
    })

    // POST { sessionId, track } -> attach an existing chat to HQ (track=true) or detach it.
    route('track', async (req) => {
      if (req.method !== 'POST') throw Object.assign(new Error('POST only'), { status: 405 })
      const { sessionId, track: on } = await readJson(req)
      const result = await track(sessionId, { untrack: !on })
      return { tracked: result.tracked, number: result.chat?.number ?? null }
    })

    route('mark', async (req) => {
      if (req.method !== 'POST') throw Object.assign(new Error('POST only'), { status: 405 })
      const { sessionId, hq } = await readJson(req)
      if (typeof sessionId !== 'string' || !sessionId.startsWith('session-')) throw Object.assign(new Error('bad sessionId'), { status: 400 })
      const s = await update((st) => {
        if (hq) st.hq = sessionId
        else if (st.hq === sessionId) st.hq = null
      })
      return { hq: s.hq }
    })
  })
}
