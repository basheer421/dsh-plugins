// Route admission on both sides of the DSH auth change: older DSH served plugin routes publicly and
// expected handlers to call connection.requestRejection; DSH 0.3 removed that method and gates routes in
// the web server (auth defaults to 'required').
// Run: node --test packages/hq/test/route-auth.test.js
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const DSH_HOME = await mkdtemp(join(tmpdir(), 'dsh-hq-route-auth-'))
process.env.DSH_HOME = DSH_HOME

const { apply } = await import('../index.js')

/** Apply the plugin to a host whose connection still has requestRejection (older DSH). */
function legacyHost() {
  const routes = new Map()
  const web = {
    effect: (fn) => fn(),
    connection: { requestRejection: (req) => (req.deny ? 401 : undefined) },
    webServer: { register(def) { routes.set(def.path, def); return () => {} } },
  }
  const ctx = {
    effect: (fn) => fn(),
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    get: () => undefined,
    inject: (_names, callback) => callback(web),
    logger: { warn: () => {} },
  }
  apply(ctx)
  return routes
}

function fakeReq({ deny = false } = {}) {
  return { method: 'POST', deny, on() { return this } }
}

test('older DSH: handler keeps the manual rejection check and no auth option is sent', async () => {
  const routes = legacyHost()
  assert.ok(routes.size >= 4)
  for (const [path, route] of routes) assert.equal('auth' in route, false, `${path} sends no auth option to an old web server`)

  const stateRoute = routes.get('/plugins/dsh-hq/state')
  const denied = { status: 0, body: '', writeHead(status) { this.status = status }, end(text) { this.body = text } }
  await stateRoute.handler(fakeReq({ deny: true }), denied)
  assert.equal(denied.status, 401)
  assert.deepEqual(JSON.parse(denied.body), { error: 'unauthorized' })

  const allowed = { status: 0, body: '', writeHead(status) { this.status = status }, end(text) { this.body = text } }
  await stateRoute.handler(fakeReq(), allowed)
  assert.equal(allowed.status, 200)
  assert.deepEqual(JSON.parse(allowed.body).hq, [])

  await rm(DSH_HOME, { recursive: true, force: true })
})
