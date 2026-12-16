// End-to-end flow for dsh-hq 0.7.0: one HQ per workspace.
// Drives the real plugin (all six tools plus the /state and /mark routes) through a fake host with four
// workspaces, then renders the real sidebar client module against the /state response.
// Run: node --test packages/hq/test/flow.test.js
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const DSH_HOME = await mkdtemp(join(tmpdir(), 'dsh-hq-flow-'))
process.env.DSH_HOME = DSH_HOME

const { apply } = await import('../index.js')

// ---------- fake host: four workspaces, their HQ chats, and the session controller ----------

const WORKSPACES = [
  { id: 'ws-security', path: '/w/security', title: 'Security' },
  { id: 'ws-northstar', path: '/w/north-star', title: 'North Star' },
  { id: 'ws-hugfeed', path: '/w/hugfeed', title: 'HugFeed' },
  { id: 'ws-aieng', path: '/w/ai-eng', title: 'AI_ENG' },
]

const sessions = new Map()
const workspaces = WORKSPACES.map(({ id, path, title }, index) => {
  const sessionId = `session-hq-${index + 1}`
  sessions.set(sessionId, { sessionId, title: `HQ ${title}`, cwd: path, updatedAt: 1, running: false })
  return { ...WORKSPACES[index], createdAt: `2026-12-0${index + 1}T00:00:00.000Z`, sessionIds: [sessionId] }
})
const hqExec = index => ({ agent: { id: `session-hq-${index + 1}`, session: { id: `session-hq-${index + 1}` } } })

const cwdBySession = new Map([...sessions].map(([id, item]) => [id, item.cwd]))
const workingDirectory = { get: session => cwdBySession.get(session?.id) }

const registry = {
  list: () => workspaces,
  get: id => workspaces.find(w => w.id === id),
  resolveByPath: async path => workspaces.find(w => w.path === path),
  archivedSessionIds: [],
}

let created = 0
const creates = []
const prompts = []
const controller = {
  async list() { return { items: [...sessions.values()] } },
  async events() {
    return { records: [{ type: 'assistant/message', data: { message: [{ type: 'text', text: 'done here\n\nSTATUS: waiting' }] } }], hasMore: false }
  },
  async create(request) {
    creates.push(request)
    const sessionId = `session-new${++created}`
    // The real host derives cwd from the target workspace when create() receives a workspaceId.
    const cwd = request.cwd ?? workspaces.find(w => w.id === request.workspaceId)?.path ?? '/w/created'
    sessions.set(sessionId, { sessionId, title: '', cwd, updatedAt: Date.now(), running: false })
    return { sessionId }
  },
  async rename({ sessionId, title }) { sessions.get(sessionId).title = title },
  async prompt(request) { prompts.push(request) },
}

const routes = new Map()
const webServer = { register(def) { routes.set(def.path, def); return () => {} } }
// DSH 0.3 removed connection.requestRejection: the web server admits requests itself (auth: 'required').
const connection = {}

const tools = new Map()
const ctx = {
  effect: (fn) => fn(),
  systemPrompt: { section: () => () => {} },
  tools: { register(def) { tools.set(def.name, def); return () => {} } },
  get(name) {
    if (name === 'workspaceRegistry') return registry
    if (name === 'sessionController') return controller
    if (name === 'workingDirectory') return workingDirectory
    return undefined
  },
  inject(_names, callback) { callback({ effect: (fn) => fn(), webServer, connection }) },
  logger: { warn: () => {} },
}
apply(ctx)

const run = (name, args, exec) => tools.get(name).execute(args, exec)

/** Drive one registered HTTP route with a JSON body and return the parsed reply. */
async function callRoute(path, body) {
  const route = routes.get(`/plugins/dsh-hq/${path}`)
  assert.ok(route, `route ${path} registered`)
  const handler = route.handler
  const listeners = { data: [], end: [], error: [] }
  const req = { method: 'POST', on(event, fn) { listeners[event]?.push(fn); return req } }
  const res = { status: 0, body: '', writeHead(status) { this.status = status }, end(text) { this.body = text } }
  queueMicrotask(() => {
    for (const fn of listeners.data) fn(Buffer.from(body === undefined ? '' : JSON.stringify(body)))
    for (const fn of listeners.end) fn()
  })
  await handler(req, res)
  assert.equal(res.status, 200, `route ${path} status`)
  return JSON.parse(res.body)
}

const textOfNode = node => {
  if (node == null || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOfNode).join(' ')
  return textOfNode(node.children)
}

test('one HQ per workspace end to end', async (t) => {
  await t.test('every workspace opens its own chats, each numbered from #1', async () => {
    for (let i = 0; i < WORKSPACES.length; i++) {
      const { id, path, title } = WORKSPACES[i]
      const reply = await run('hq_open_chat', { title: `${title} topic`, brief: `Do ${title}` }, hqExec(i))
      assert.match(reply, new RegExp(`chat #1 "${title} topic" \\(session-new${i + 1}\\)`), title)
      assert.equal(creates.at(-1).workspaceId, id, `${title} chat joins its workspace`)
      assert.equal(sessions.get(`session-new${i + 1}`).cwd, path)
    }
    // A folder no workspace owns stays in its own bucket instead of hijacking the caller's workspace.
    const stray = await run('hq_open_chat', { title: 'Loose topic', brief: 'Do loose', cwd: '/plain/dir' }, hqExec(0))
    assert.match(stray, /chat #1 "Loose topic"/)
    assert.deepEqual(creates.at(-1), { cwd: '/plain/dir' })
  })

  await t.test('each workspace can hold its own HQ; marking one never clears another', async () => {
    for (let i = 0; i < WORKSPACES.length; i++) {
      const reply = await run('hq_set_hq', {}, hqExec(i))
      assert.match(reply, new RegExp(`HQ for ${WORKSPACES[i].title} \\(${WORKSPACES[i].path}\\) is now session-hq-${i + 1}`))
    }
    const state = await callRoute('state')
    assert.deepEqual(new Set(state.hq), new Set(['session-hq-1', 'session-hq-2', 'session-hq-3', 'session-hq-4']))

    // Take over one workspace's HQ from the sidebar, then unmark it: the other three stars stay.
    const marked = await callRoute('mark', { sessionId: 'session-new2', hq: true })
    assert.deepEqual(new Set(marked.hq), new Set(['session-hq-1', 'session-new2', 'session-hq-3', 'session-hq-4']))
    assert.equal(marked.workspace, 'ws-northstar')
    const unmarked = await callRoute('mark', { sessionId: 'session-new2', hq: false })
    assert.deepEqual(new Set(unmarked.hq), new Set(['session-hq-1', 'session-hq-3', 'session-hq-4']))
  })

  await t.test('hq_list_chats shows only the calling workspace; all=true shows every one', async () => {
    for (let i = 0; i < WORKSPACES.length; i++) {
      const list = await run('hq_list_chats', {}, hqExec(i))
      assert.match(list, new RegExp(`Workspace: ${WORKSPACES[i].title} \\(${WORKSPACES[i].path}\\)`))
      assert.match(list, new RegExp(`${WORKSPACES[i].title} topic`))
      for (let j = 0; j < WORKSPACES.length; j++) {
        if (j !== i) assert.doesNotMatch(list, new RegExp(`${WORKSPACES[j].title} topic`), `${WORKSPACES[i].title} must not see ${WORKSPACES[j].title}`)
      }
      assert.doesNotMatch(list, /Loose topic/)
    }

    // An HQ chat whose working directory moved out of its folder still belongs to its workspace.
    cwdBySession.set('session-hq-1', '/plain/dir')
    const moved = await run('hq_list_chats', {}, hqExec(0))
    cwdBySession.set('session-hq-1', '/w/security')
    assert.match(moved, /Workspace: Security \(\/w\/security\)/)
    assert.doesNotMatch(moved, /Workspace: ungrouped chats/)

    const all = await run('hq_list_chats', { all: true }, hqExec(0))
    for (const { title } of WORKSPACES) assert.match(all, new RegExp(`${title} topic`))
    assert.match(all, /Loose topic/)
    assert.match(all, /Workspace: ungrouped chats/)
    // North Star was unmarked in the previous step; the others still have their HQ.
    assert.match(all, /Workspace: North Star \(\/w\/north-star\)\nHQ chat: \(none set; use hq_set_hq\)/)
    assert.match(all, /Workspace: Security \(\/w\/security\)\nHQ chat: session-hq-1/)
  })

  await t.test('number references resolve inside the calling workspace first', async () => {
    for (let i = 0; i < WORKSPACES.length; i++) {
      const read = await run('hq_read_chat', { chat: '#1' }, hqExec(i))
      assert.match(read, new RegExp(`Chat "${WORKSPACES[i].title} topic" \\(session-new${i + 1}\\)`), WORKSPACES[i].title)
    }
    const sent = await run('hq_message_chat', { chat: '#1', text: 'steer security' }, hqExec(0))
    assert.match(sent, /Delivered to "Security topic"/)
    assert.equal(prompts.at(-1).sessionId, 'session-new1')
    assert.match(prompts.at(-1).content[0].text, /^\[from HQ\] steer security$/)

    // The stray chat is reachable by id even though it is outside every workspace.
    const readStray = await run('hq_read_chat', { chat: 'session-new5' }, hqExec(0))
    assert.match(readStray, /Chat "Loose topic"/)
  })

  await t.test('routes rely on the modern web server auth instead of the removed requestRejection', async () => {
    assert.ok(routes.size >= 4, 'all sidebar routes registered')
    for (const [path, route] of routes) assert.equal(route.auth, 'required', `${path} requires an authenticated browser session`)
  })

  await t.test('the /state payload is the flat HQ id list the sidebar rows consume', async () => {
    await run('hq_set_hq', {}, hqExec(1)) // restore North Star's HQ
    const state = await callRoute('state')
    assert.deepEqual(new Set(state.hq), new Set(['session-hq-1', 'session-hq-2', 'session-hq-3', 'session-hq-4']))
    for (let i = 1; i <= 4; i++) assert.equal(state.chats[`session-new${i}`].number, 1)
    assert.equal(state.chats['session-new5'].number, 1)
  })

  await t.test('the real sidebar client stars every workspace HQ and labels the menu', async () => {
    const state = await callRoute('state')
    const registered = new Map()
    const React = {
      Fragment: Symbol('Fragment'),
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState: initial => [initial, () => {}],
      useEffect: () => {},
    }
    let factory
    globalThis.window = {
      __ModuleLoader__: { load: (def) => { factory = def.factory } },
      addEventListener() {},
      removeEventListener() {},
    }
    globalThis.document = { createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild() {} } }
    globalThis.fetch = async () => ({ ok: true, json: async () => state })
    const realSetInterval = globalThis.setInterval
    globalThis.setInterval = () => 0
    try {
      await import('../lib/client.js')
      const client = factory(name => (name === 'react' ? React : undefined))
      client.apply({
        effect: (fn) => fn(),
        slots: {
          inject: (_name, fn) => fn(),
          register: (def, component) => registered.set(def.name, component),
        },
      })
      await new Promise(resolve => setTimeout(resolve, 25)) // let the first /state fetch land

      const lead = registered.get('sidebar.session.row.leading')
      const trail = registered.get('sidebar.session.row.trailing')
      const hover = registered.get('sidebar.session.row.hover')
      const menu = registered.get('sidebar.workspaces.session.menu.item')

      for (let i = 1; i <= 4; i++) {
        const id = `session-hq-${i}`
        assert.match(textOfNode(lead({ sessionId: id })), /★/, `${id} gets a star`)
        assert.match(textOfNode(trail({ sessionId: id })), /HQ/, `${id} gets the HQ tag`)
        assert.match(textOfNode(hover({ sessionId: id })), /this workspace's overview chat/)
      }
      assert.equal(lead({ sessionId: 'session-new1' }), null, 'topic chats get no star')
      assert.match(textOfNode(menu({ sessionId: 'session-hq-1' })), /Unmark HQ/)
      const label = textOfNode(menu({ sessionId: 'session-new1' }))
      assert.match(label, /Mark as HQ \(this workspace\)/)
      assert.doesNotMatch(label, /Track in HQ/) // it is already tracked
    } finally {
      globalThis.setInterval = realSetInterval
    }
  })
})

test('the state file is v2, keyed by workspace, and keeps every chat', async () => {
  const { readFile } = await import('node:fs/promises')
  const saved = JSON.parse(await readFile(join(DSH_HOME, 'hq', 'state.json'), 'utf8'))
  assert.equal(saved.version, 2)
  assert.deepEqual(saved.hq, {
    'ws-security': 'session-hq-1',
    'ws-northstar': 'session-hq-2',
    'ws-hugfeed': 'session-hq-3',
    'ws-aieng': 'session-hq-4',
  })
  assert.deepEqual(Object.keys(saved.chats).sort(), ['session-new1', 'session-new2', 'session-new3', 'session-new4', 'session-new5'])
  await rm(DSH_HOME, { recursive: true, force: true })
})
