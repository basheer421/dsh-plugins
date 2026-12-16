// dsh-hq: one HQ chat per DSH workspace that opens a separate chat per big topic, tracks them, reads them
// and talks to them. Each workspace's HQ manages only that workspace's chats.
//
// Host half: six tools every agent sees (hq_open_chat, hq_track_chat, hq_list_chats, hq_read_chat,
// hq_message_chat, hq_set_hq), a small JSON index at ~/.dsh/hq/state.json keyed by workspace
// (`hq: { [workspaceId]: sessionId }`, every chat entry carries its `workspaceId`), and routes the sidebar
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

export const STATE_VERSION = 2
/** Bucket for chats whose workspace cannot be resolved (e.g. a folder that is no longer registered). */
export const UNGROUPED = 'ungrouped'

const workspaceOfChat = chat => chat?.workspaceId ?? UNGROUPED

/** The flat list of HQ chat ids (one per workspace), as the sidebar client consumes it. */
const hqIds = state => Object.values(state.hq ?? {}).filter(id => typeof id === 'string' && id)

/**
 * Smallest number not held by a chat in the same workspace that still needs it. Numbers are per
 * workspace, so every workspace runs #1, #2, ... A number held by a recyclable chat is taken over:
 * that chat is retired (keeps its entry, loses its badge), so "#3" names exactly one live chat there.
 */
export function takeNumber(state, forChat, now = Date.now()) {
  const workspace = workspaceOfChat(forChat)
  const holders = new Map()
  for (const c of Object.values(state.chats)) {
    if (c !== forChat && c.number && workspaceOfChat(c) === workspace) holders.set(c.number, c)
  }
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

/** Give every chat a workspace, color and number, independently per workspace. */
export function assignLooks(state) {
  let changed = false
  const groups = new Map()
  for (const chat of Object.values(state.chats)) {
    if (!chat.workspaceId) { chat.workspaceId = UNGROUPED; changed = true }
    if (!groups.has(chat.workspaceId)) groups.set(chat.workspaceId, [])
    groups.get(chat.workspaceId).push(chat)
  }
  for (const chats of groups.values()) {
    chats.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    for (const chat of chats) {
      const others = chats.filter(c => c !== chat)
      if (!chat.color) { chat.color = leastUsed(PALETTE, others.map(c => c.color)); changed = true }
      if (!chat.number && !chat.retired) { chat.number = takeNumber(state, chat); changed = true }
      if ('animal' in chat) { delete chat.animal; changed = true }
    }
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

const blankState = () => ({ version: STATE_VERSION, hq: {}, chats: {} })

const isCurrent = raw => raw?.version === STATE_VERSION && raw.hq !== null && typeof raw.hq === 'object' && !Array.isArray(raw.hq)

const normalizeState = raw => ({
  version: STATE_VERSION,
  hq: { ...(raw.hq ?? {}) },
  chats: raw.chats ?? {},
})

/**
 * v1 -> v2: the single global HQ and each chat's cwd become a workspace key. Chats keep their title and
 * color; numbers are renumbered per workspace in creation order, so every workspace starts at #1 (v1
 * numbers were global, e.g. #3 in a workspace that has no #1 or #2). A chat or HQ whose workspace cannot
 * be resolved lands under "ungrouped" so nothing is lost.
 * `resolveWorkspace({ sessionId, cwd })` returns a workspace id or undefined.
 */
export async function migrateState(raw, resolveWorkspace) {
  const chats = { ...(raw.chats ?? {}) }
  const ids = Object.keys(chats)
  const resolved = await Promise.all(ids.map(id => resolveWorkspace({ sessionId: id, cwd: chats[id]?.cwd ?? null }).catch(() => undefined)))
  ids.forEach((id, i) => { chats[id] = { ...chats[id], workspaceId: chats[id]?.workspaceId ?? resolved[i] ?? UNGROUPED } })
  const next = new Map()
  for (const id of [...ids].sort((a, b) => (Date.parse(chats[a]?.createdAt) || 0) - (Date.parse(chats[b]?.createdAt) || 0))) {
    const chat = chats[id]
    if (!chat || chat.retired) continue // a retired chat already gave up its number
    const workspace = chat.workspaceId
    const number = (next.get(workspace) ?? 0) + 1
    next.set(workspace, number)
    chat.number = number
  }
  const hq = {}
  if (typeof raw.hq === 'string' && raw.hq) {
    const workspace = await resolveWorkspace({ sessionId: raw.hq }).catch(() => undefined)
    hq[workspace ?? UNGROUPED] = raw.hq
  }
  return { version: STATE_VERSION, hq, chats }
}

async function load(ctx) {
  let raw
  try {
    raw = JSON.parse(await readFile(STATE_FILE, 'utf8'))
  } catch {
    return blankState()
  }
  if (isCurrent(raw)) return normalizeState(raw)
  const migrated = await migrateState(raw, entry => resolveWorkspace(ctx, entry))
  await save(migrated).catch(() => {}) // persist once, so later loads are plain reads
  return migrated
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

async function update(ctx, change) {
  const state = await load(ctx)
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

/**
 * Which workspace a chat belongs to. Registry membership first (exact, and survives a renamed folder),
 * then the chat's cwd, then the session list's cwd for chats that are not attached to a workspace.
 * Returns undefined when the chat belongs to no workspace; callers that act on a chat fall back to their
 * own workspace, while migration uses UNGROUPED.
 */
async function resolveWorkspace(ctx, { sessionId, cwd } = {}) {
  const registry = ctx.get('workspaceRegistry')
  if (!registry) return undefined
  const fromPath = async (path) => {
    try { return (await registry.resolveByPath(path))?.id } catch { return undefined }
  }
  try {
    if (sessionId) {
      const owner = registry.list().find(w => w.sessionIds.includes(sessionId))
      if (owner) return owner.id
    }
  } catch {}
  if (cwd) return fromPath(cwd)
  if (sessionId) {
    try {
      const controller = ctx.get('sessionController')
      if (!controller) return undefined
      const { items } = await controller.list({}, AbortSignal.timeout(15_000))
      const item = items.find(i => i.sessionId === sessionId)
      if (item?.cwd) return fromPath(item.cwd)
    } catch {}
  }
  return undefined
}

/** The calling chat's workspace; UNGROUPED when this chat is not in a registered workspace. */
async function callerWorkspace(ctx, exec) {
  return (await resolveWorkspace(ctx, { sessionId: sessionIdOf(exec), cwd: cwdOf(ctx, exec) })) ?? UNGROUPED
}

/** Human label for a workspace id, for tool output. */
function workspaceLabel(ctx, id) {
  try {
    const workspace = ctx.get('workspaceRegistry')?.get?.(id)
    if (workspace) return `${workspace.title} (${workspace.path})`
  } catch {}
  return id === UNGROUPED ? 'ungrouped chats' : id
}

/**
 * Resolve a chat reference (id, #number or title part). Numbers are per workspace, so the caller's
 * workspace is searched first; a reference found only in another workspace is still accepted when it is
 * unambiguous there.
 */
export function resolveChatId(state, ref, workspaceId) {
  const key = String(ref ?? '').trim()
  if (!key) throw new Error('chat id or title is required')
  if (state.chats[key]) return key
  const scoped = workspaceId === undefined
    ? Object.entries(state.chats)
    : Object.entries(state.chats).filter(([, c]) => workspaceOfChat(c) === workspaceId)
  const elsewhere = workspaceId === undefined ? [] : Object.entries(state.chats).filter(([, c]) => workspaceOfChat(c) !== workspaceId)
  const num = /^#?(\d+)$/.exec(key)
  if (num) {
    const n = Number(num[1])
    const hits = scoped.filter(([, c]) => c.number === n)
    if (hits.length === 1) return hits[0][0]
    if (hits.length > 1) throw new Error(`#${n} matches ${hits.length} chats in this workspace; use the chat id`)
    const outside = elsewhere.filter(([, c]) => c.number === n)
    if (outside.length === 1) return outside[0][0]
    if (outside.length > 1) throw new Error(`no HQ chat #${n} in this workspace, and #${n} exists in ${outside.length} other workspaces; call hq_list_chats with all=true`)
    throw new Error(`no HQ chat #${n}; call hq_list_chats`)
  }
  if (state.chats[`session-${key}`]) return `session-${key}`
  const lower = key.toLowerCase()
  const match = ([id, c]) => id.includes(key) || String(c.title ?? '').toLowerCase().includes(lower)
  const hits = scoped.filter(match)
  if (hits.length === 1) return hits[0][0]
  if (hits.length > 1) throw new Error(`"${key}" matches ${hits.length} chats: ${hits.map(([id, c]) => `${c.title} (${id})`).join(', ')}`)
  const outside = elsewhere.filter(match)
  if (outside.length === 1) return outside[0][0]
  if (outside.length > 1) throw new Error(`"${key}" matches ${outside.length} chats in other workspaces: ${outside.map(([id, c]) => `${c.title} (${id})`).join(', ')}`)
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
Each DSH workspace has its own HQ chat: the user works through that workspace's pinned HQ chat, which holds the whole picture for that workspace, plus one separate chat per big topic. An HQ only sees and manages its own workspace's chats.
- If this chat is HQ for the current workspace (hq_list_chats marks it): keep the overview. For any big or long-running topic, open a dedicated chat with hq_open_chat (clear title, short plain brief: goal, repo/cwd, constraints, done-when, key facts; bullets, no essays). The new chat joins this workspace. The user reads and talks in topic chats directly, so the brief must not make them verbose. Small questions you answer yourself. Before opening, check hq_list_chats so the same topic is not opened twice; continue an existing chat with hq_message_chat instead. hq_list_chats all=true shows the whole harness when you need to look outside this workspace.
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
      const state = await load(ctx)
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
        await update(ctx, (s) => {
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
    description: 'Open a NEW top-level chat in the sidebar for one big topic, start it with a self-contained brief, and track it in this workspace\'s HQ index. Use for large or long-running work that deserves its own conversation; the new chat can use subagents itself. Returns the new chat id.',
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
      const callerWs = await callerWorkspace(ctx, exec)
      const preset = presetOf(ctx, exec)
      // A chat opened in a registered workspace joins that workspace. A chat opened in a folder no workspace
      // owns is ungrouped (the caller no longer sees it by default) — it is not silently moved into the caller's
      // workspace, because the folder is the whole point of the chat.
      const owner = cwd ? await resolveWorkspace(ctx, { cwd }) : undefined
      const workspaceId = owner ?? (cwd ? UNGROUPED : callerWs)
      const request = owner ? { workspaceId: owner } : cwd ? { cwd } : {}
      if (preset) request.agentPreset = preset
      const { sessionId } = await controller.create(request)
      try {
        await controller.rename({ sessionId, title })
      } catch (error) {
        ctx.logger?.warn?.(`dsh-hq: could not title ${sessionId}: ${error}`)
      }
      await refreshStatuses().catch(() => {}) // fresh done/activity so a 3-day-done chat's number can be reused
      const state = await load(ctx)
      const hqId = state.hq[workspaceId] ?? callerId
      const saved = await update(ctx, (s) => {
        s.chats[sessionId] = { title, cwd: cwd ?? null, workspaceId, openedBy: callerId ?? null, createdAt: new Date().toISOString(), brief: brief.slice(0, 400) }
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
    const state = await load(ctx)
    if (Object.values(state.hq).includes(sessionId)) throw Object.assign(new Error('that is the HQ chat itself'), { status: 400 })
    if (untrack) {
      if (!state.chats[sessionId]) return { tracked: false, changed: false }
      await update(ctx, (s) => { delete s.chats[sessionId] })
      return { tracked: false, changed: true, title: state.chats[sessionId].title }
    }
    if (state.chats[sessionId]) {
      const saved = await update(ctx, (s) => {
        if (title) s.chats[sessionId].title = title
        if (note) s.chats[sessionId].brief = note.slice(0, 400)
        if (!s.chats[sessionId].workspaceId) s.chats[sessionId].workspaceId = UNGROUPED
      })
      return { tracked: true, changed: Boolean(title || note), chat: saved.chats[sessionId] }
    }
    const { items } = await controllerOf(ctx).list({}, AbortSignal.timeout(15_000))
    const item = items.find(i => i.sessionId === sessionId)
    if (!item) throw Object.assign(new Error(`no chat ${sessionId}`), { status: 404 })
    const workspaceId = (await resolveWorkspace(ctx, { sessionId, cwd: item.cwd })) ?? UNGROUPED
    await refreshStatuses().catch(() => {}) // lets a 3-day-done chat give up its number
    const saved = await update(ctx, (s) => {
      s.chats[sessionId] = {
        title: (title || item.title || sessionId).slice(0, 80),
        cwd: item.cwd ?? null,
        workspaceId,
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
    description: 'Attach an existing chat that HQ did not open (the user started it themselves) so this workspace\'s HQ tracks it: it gets a number and badge, shows in hq_list_chats, and works with hq_read_chat / hq_message_chat. untrack=true detaches it (the chat itself is untouched). The user can also do this from the sidebar row menu ("Track in HQ").',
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
      const state = await load(ctx)
      const ref = args.chat.trim()
      const workspaceId = await callerWorkspace(ctx, exec)
      const sessionId = args.untrack || !ref.startsWith('session-') ? resolveChatId(state, ref, workspaceId) : ref
      const result = await track(sessionId, { title: args.title?.trim(), note: args.note?.trim(), untrack: args.untrack, by: sessionIdOf(exec) })
      if (args.untrack) return result.changed ? `Detached "${result.title}" (${sessionId}) from HQ.` : `${sessionId} was not tracked.`
      const c = result.chat
      return `Tracking chat #${c.number} "${c.title}" (${sessionId}). It has no STATUS-line habit, so its status shows running/idle unless it ends a reply with "STATUS: done|blocked|waiting"; tell it via hq_message_chat if you want that.`
    },
  })

  register({
    name: 'hq_list_chats',
    description: 'List this workspace\'s topic chats, newest first, with running/idle state and last activity, plus which chat is HQ here. Call before opening a chat (avoid duplicates) and whenever the user asks where things stand. all=true lists every workspace instead.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        all: { type: 'boolean', description: 'List every workspace\'s chats, not just this workspace\'s.' },
      },
    },
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      refreshedAt = 0 // a tool call always wants fresh status
      await refreshStatuses().catch(() => {})
      const state = await load(ctx)
      const here = sessionIdOf(exec)
      const all = args.all === true
      const order = []
      if (all) {
        // Registry order first, then any workspace only the index still knows about.
        try { for (const workspace of ctx.get('workspaceRegistry')?.list() ?? []) order.push(workspace.id) } catch {}
        for (const id of [...Object.values(state.chats).map(workspaceOfChat), ...Object.keys(state.hq)]) if (!order.includes(id)) order.push(id)
      } else {
        order.push(await callerWorkspace(ctx, exec))
      }
      const section = (workspaceId) => {
        const chats = Object.entries(state.chats)
          .filter(([, c]) => workspaceOfChat(c) === workspaceId)
          .map(([id, c]) => ({ id, ...c }))
        const live = chats.filter(c => !c.retired)
        const hqId = state.hq[workspaceId] ?? null
        const header = `Workspace: ${workspaceLabel(ctx, workspaceId)}\nHQ chat: ${hqId ?? '(none set; use hq_set_hq)'}${hqId && hqId === here ? '  <- this chat' : ''}`
        if (live.length === 0) return `${header}\nNo topic chats yet.`
        const rows = live
          .sort((a, b) => (b.lastActivity ?? Date.parse(b.createdAt)) - (a.lastActivity ?? Date.parse(a.createdAt)))
          .map((c) => {
            const status = c.status ?? 'idle (no STATUS line yet)'
            const last = new Date(c.lastActivity ?? Date.parse(c.createdAt)).toISOString().slice(0, 16).replace('T', ' ')
            return `| #${c.number ?? '?'} | ${c.title} | ${status} | ${last} UTC | ${c.id} |`
          })
        const retired = chats.filter(c => c.retired).length
        return `${header}\n\n| # | Chat | Status | Last activity | Id |\n|---|---|---|---|---|\n${rows.join('\n')}\n`
          + (retired ? `\n${retired} older done chat(s) gave up their numbers and are hidden here.` : '')
      }
      const groups = all
        ? order.filter(workspaceId => state.hq[workspaceId] || Object.values(state.chats).some(c => workspaceOfChat(c) === workspaceId))
        : order
      return `${groups.map(section).join('\n\n')}\n\n`
        + 'Status: running, or the chat\'s last STATUS line (done / blocked / waiting), or archived. Done chats show a gray number in the sidebar; after 3 idle days their number is reused. Numbers are per workspace: each workspace runs #1, #2, ... and the user sees these numbers in the sidebar.'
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
      const state = await load(ctx)
      const workspaceId = await callerWorkspace(ctx, exec)
      const sessionId = resolveChatId(state, args.chat, workspaceId)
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
      const state = await load(ctx)
      const workspaceId = await callerWorkspace(ctx, exec)
      const sessionId = resolveChatId(state, args.chat, workspaceId)
      if (sessionId === sessionIdOf(exec)) throw new Error('that is this chat; just answer here')
      const text = args.text.trim() // checkArgs guarantees a non-empty string
      // Label the real sender: HQ, a numbered topic chat, or some other chat (e.g. a side chat doing setup).
      const from = sessionIdOf(exec)
      const label = from && Object.values(state.hq).includes(from)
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
    description: 'Mark a chat as HQ for its workspace (default: this chat, in this workspace), or clear that workspace\'s HQ with clear=true. Each workspace has at most one HQ chat; the HQ chat gets a gold marker in the sidebar.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        chat: { type: 'string', description: 'Chat id; defaults to the calling chat.' },
        clear: { type: 'boolean', description: 'Clear this workspace\'s HQ marker instead.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const here = sessionIdOf(exec)
      const state = await load(ctx)
      const callerWs = await callerWorkspace(ctx, exec)
      // A chat's own workspace wins, so marking a chat from another workspace moves that other HQ.
      const workspaceOf = async id => state.chats[id]?.workspaceId
        ?? Object.entries(state.hq).find(([, value]) => value === id)?.[0]
        ?? (await resolveWorkspace(ctx, { sessionId: id }))
      if (args.clear) {
        const id = args.chat?.trim()
        const workspace = (id && id !== here ? await workspaceOf(id) : undefined) ?? callerWs
        await update(ctx, (s) => { delete s.hq[workspace] })
        return `HQ cleared for ${workspaceLabel(ctx, workspace)}.`
      }
      const id = args.chat?.trim() || here
      if (!id) throw new Error('could not resolve the calling chat id')
      const workspace = (await workspaceOf(id)) ?? callerWs
      await update(ctx, (s) => { s.hq[workspace] = id })
      return `HQ for ${workspaceLabel(ctx, workspace)} is now ${id}.`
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
    // Older DSH served plugin routes publicly and exposed connection.requestRejection for the check.
    // DSH 0.3 gates routes in the web server itself (default auth 'required') and removed that method,
    // so rely on the server's own admission there instead of calling into connection.
    const manualRejection = typeof web.connection?.requestRejection === 'function'
    const route = (path, handler) => web.effect(() => web.webServer.register({
      kind: 'exact',
      path: `${BASE}/${path}`,
      ...(manualRejection ? {} : { auth: 'required' }),
      handler: async (req, res) => {
        const rejection = manualRejection ? web.connection.requestRejection(req) : undefined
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
      const s = await load(ctx)
      if (assignLooks(s)) await save(s)
      return {
        hq: hqIds(s), // flat: the sidebar rows only receive a sessionId, so they check membership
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
      const s = await update(ctx, (st) => {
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

    // POST { sessionId, hq } -> set or clear the HQ marker for that chat's workspace only.
    route('mark', async (req) => {
      if (req.method !== 'POST') throw Object.assign(new Error('POST only'), { status: 405 })
      const { sessionId, hq } = await readJson(req)
      if (typeof sessionId !== 'string' || !sessionId.startsWith('session-')) throw Object.assign(new Error('bad sessionId'), { status: 400 })
      const state = await load(ctx)
      // The row menu only sends a sessionId, so find its workspace: index entry, existing HQ mark, then registry.
      const workspace = state.chats[sessionId]?.workspaceId
        ?? Object.entries(state.hq).find(([, value]) => value === sessionId)?.[0]
        ?? (await resolveWorkspace(ctx, { sessionId }))
        ?? UNGROUPED
      const s = await update(ctx, (st) => {
        if (hq) st.hq[workspace] = sessionId
        else if (st.hq[workspace] === sessionId) delete st.hq[workspace]
      })
      return { hq: hqIds(s), workspace }
    })
  })
}
