// State tests for dsh-hq: v1 -> v2 migration and per-workspace numbering.
// Run: node --test packages/hq/test/state.test.js
import assert from 'node:assert/strict'
import test from 'node:test'

import { STATE_VERSION, UNGROUPED, assignLooks, migrateState, resolveChatId, takeNumber } from '../index.js'

const at = day => `2026-12-0${day}T00:00:00.000Z`

/** The v1 file shape: one global HQ, chat entries with cwd but no workspaceId. */
const v1 = () => ({
  hq: 'session-hq',
  chats: {
    'session-a1': { title: 'A one', cwd: '/work/a', createdAt: at(1), color: '#e5484d', number: 1, status: 'waiting' },
    'session-a2': { title: 'A two', cwd: '/work/a', createdAt: at(2), color: '#3e9bf5', number: 2, status: 'done' },
    'session-b1': { title: 'B one', cwd: '/work/b', createdAt: at(3), color: '#30a46c', number: 3 },
    'session-gone': { title: 'Gone', cwd: '/work/missing', createdAt: at(4), number: 4 },
  },
})

/** Stand-in for the host: /work/a -> ws-a, /work/b -> ws-b, the HQ chat lives in ws-a, everything else unknown. */
const resolveWorkspace = async ({ sessionId, cwd }) => {
  if (sessionId === 'session-hq') return 'ws-a'
  if (cwd === '/work/a') return 'ws-a'
  if (cwd === '/work/b') return 'ws-b'
  return undefined
}

test('v1 state migrates to one HQ per workspace without losing chats', async () => {
  const migrated = await migrateState(v1(), resolveWorkspace)

  assert.equal(migrated.version, STATE_VERSION)
  assert.deepEqual(migrated.hq, { 'ws-a': 'session-hq' }) // the old single HQ now belongs to its workspace
  assert.deepEqual(Object.keys(migrated.chats).sort(), Object.keys(v1().chats).sort())
  assert.equal(migrated.chats['session-a1'].workspaceId, 'ws-a')
  assert.equal(migrated.chats['session-a2'].workspaceId, 'ws-a')
  assert.equal(migrated.chats['session-b1'].workspaceId, 'ws-b')
  assert.equal(migrated.chats['session-gone'].workspaceId, UNGROUPED) // unresolved cwd is kept, not dropped
  assert.equal(migrated.chats['session-a1'].title, 'A one')
  assert.equal(migrated.chats['session-a1'].color, '#e5484d')
  assert.equal(migrated.chats['session-a1'].status, 'waiting')
})

test('migration numbers every workspace from #1', async () => {
  const { chats } = await migrateState(v1(), resolveWorkspace)

  assert.equal(chats['session-a1'].number, 1)
  assert.equal(chats['session-a2'].number, 2)
  assert.equal(chats['session-b1'].number, 1) // was #3 globally
  assert.equal(chats['session-gone'].number, 1)
})

test('a v1 state with no HQ migrates to an empty HQ map', async () => {
  const migrated = await migrateState({ hq: null, chats: {} }, resolveWorkspace)
  assert.deepEqual(migrated.hq, {})
  assert.deepEqual(migrated.chats, {})
})

test('numbers are per workspace: identical numbers coexist and resolve inside their workspace', async () => {
  const state = { version: STATE_VERSION, hq: {}, chats: {} }

  const add = (workspaceId, day) => {
    const id = `session-${workspaceId}-${day}`
    state.chats[id] = { title: id, workspaceId, createdAt: at(day) }
    return id
  }
  const a1 = add('ws-a', 1)
  const a2 = add('ws-a', 2)
  const b1 = add('ws-b', 3)

  assert.equal(assignLooks(state), true)
  assert.equal(state.chats[a1].number, 1)
  assert.equal(state.chats[a2].number, 2)
  assert.equal(state.chats[b1].number, 1) // the second workspace starts over at #1
  assert.notEqual(state.chats[a1].color, state.chats[a2].color) // colors stay distinct inside a workspace

  assert.equal(resolveChatId(state, '#1', 'ws-a'), a1)
  assert.equal(resolveChatId(state, '#1', 'ws-b'), b1)
  assert.throws(() => resolveChatId(state, '#1'), /matches 2 chats/)
})

test('takeNumber only recycles a number inside the chat’s own workspace', async () => {
  const now = Date.parse(at(9))
  const state = {
    chats: {
      'session-old': { workspaceId: 'ws-a', number: 1, status: 'done', lastActivity: now - 4 * 86_400_000 },
      'session-live': { workspaceId: 'ws-a', number: 2, status: 'waiting', lastActivity: now },
      'session-b1': { workspaceId: 'ws-b', number: 1, status: 'waiting', lastActivity: now },
    },
  }

  // ws-a: #1 of the long-done chat is recycled; #2 stays with the live chat.
  const aNew = { workspaceId: 'ws-a' }
  assert.equal(takeNumber(state, aNew, now), 1)
  assert.equal(state.chats['session-old'].retired, true)
  assert.equal(state.chats['session-old'].number, null)

  // ws-b: its #1 is held by a live chat, so the next number is #2.
  assert.equal(takeNumber(state, { workspaceId: 'ws-b' }, now), 2)
})
