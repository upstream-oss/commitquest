// @ts-check
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMockCore } from '../core-mock.js'
import { runDemo } from '../screens/demo.js'

export const SCENES = Object.freeze(['launch', 'sync', 'profile', 'watch', 'battle', 'outro'])

/** `commitquest demo [--fast]` @param {import('../cli/context.js').Ctx} ctx @param {string[]} _a @param {{ fast?: boolean }} opts */
export async function run(ctx, _a, opts = {}) {
  const speed = opts.fast ? 2 : 1
  if (ctx.caps.json) return ctx.json({ scenes: SCENES, durationSeconds: 41 / speed, data: 'mock' })
  // Always a fresh, deterministic story, isolated from the user's own config and errors.
  const core = createMockCore({
    clock: ctx.clock,
    env: {
      CQ_MOCK_HOME: join(tmpdir(), 'commitquest-demo'),
      CQ_MOCK_STEP_MS: String(ctx.caps.animation ? 1000 / speed : 0),
    },
  })
  await core.config.set('authenticated', true)
  /** @type {import('../cli/context.js').Ctx} */
  const demoCtx = { ...ctx, core, json: ctx.json }
  await runDemo(demoCtx, { speed })
}
