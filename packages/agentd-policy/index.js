/**
 * Tool policy for agentd's headless runs — the dsh counterpart of pi's --tools / --exclude-tools.
 *
 * - Every agent created (root and subagents) gets `tools.restrict()` over the tools it can see then:
 *   denied names and pattern matches are hidden, and with `allow` set only those stay.
 * - A global guard denies a matching call anyway, so a tool registered after the agent was created
 *   (MCP servers connect lazily) can be seen but never run.
 * - `report` receives the visible tool names after restriction, so agentd's learned deny list still works.
 *
 * `keepPatterns` exempts names from `denyPatterns` (agentd's own bot browser is an MCP server).
 * @module dsh-agentd-policy
 */

import { writeFileSync } from 'node:fs'
import Schema from '@deepseek-ai/schemastery'

export const name = 'dsh-agentd-policy'
export const inject = ['tools']

export const Config = Schema.object({
  /** Exact tool names to hide and deny. */
  deny: Schema.array(Schema.string()).default([]),
  /** Regular expressions; a matching tool name is hidden and denied unless a keep pattern matches. */
  denyPatterns: Schema.array(Schema.string()).default([]),
  /** Regular expressions exempt from denyPatterns (not from deny or allow). */
  keepPatterns: Schema.array(Schema.string()).default([]),
  /**
   * With useAllow, only these tools stay visible and callable; an empty list means no tools at all.
   * A separate switch because the schema materializes a missing array as [] (which would hide everything).
   */
  useAllow: Schema.boolean().default(false),
  allow: Schema.array(Schema.string()).default([]),
  /** File that receives the visible tool names (JSON array) after each agent is restricted. */
  report: Schema.string(),
})

export function apply(ctx, config) {
  const deny = new Set(config.deny)
  const denyRe = config.denyPatterns.map((p) => new RegExp(p))
  const keepRe = config.keepPatterns.map((p) => new RegExp(p))
  const allow = config.useAllow ? new Set(config.allow) : undefined

  const blocked = (name) => {
    if (allow !== undefined && !allow.has(name)) return 'not in this run\'s tool allowlist'
    if (deny.has(name)) return 'denied for agentd runs'
    if (denyRe.some((re) => re.test(name)) && !keepRe.some((re) => re.test(name))) return 'denied for agentd runs'
    return undefined
  }

  ctx.effect(() => ctx.tools.guard((exec) => {
    const reason = blocked(exec.name)
    return reason === undefined ? undefined : `agentd policy: ${exec.name} is ${reason}`
  }))

  ctx.on('agent/created', ({ agent }) => {
    const names = ctx.tools.schemas(agent).map((s) => s.name).filter((n) => n !== 'run_code')
    const hidden = names.filter((n) => blocked(n) !== undefined)
    if (hidden.length > 0) {
      try {
        agent.ctx.tools.restrict({ deny: hidden })
      } catch (error) {
        ctx.logger.warn(`agentd-policy: restrict failed, the guard still denies calls: ${String(error)}`)
      }
    }
    const root = (agent.session?.header?.delegationDepth ?? 0) === 0
    if (config.report && root) {
      const visible = ctx.tools.schemas(agent).map((s) => s.name)
      try {
        writeFileSync(config.report, JSON.stringify(visible) + '\n')
      } catch (error) {
        ctx.logger.warn(`agentd-policy: cannot write report ${config.report}: ${String(error)}`)
      }
    }
  })
}
