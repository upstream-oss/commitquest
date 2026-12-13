// @ts-check
/**
 * The ONE place that decides which core the CLI talks to (UX spec §4).
 *
 *   default                      the real engine (src/engine), through the adapter
 *   COMMITQUEST_CORE=mock        the deterministic mock (offline demo data)
 *   any CQ_MOCK_* variable set   the mock too, so the mock's own knobs and tests keep working
 *   COMMITQUEST_ENGINE=fake      the engine's in-memory fake, through the adapter (see src/engine/index.js)
 *
 * See docs/contract-requests.md for the Engine ↔ Core mapping.
 */
import { adaptEngine } from './core-adapter.js'
import { createMockCore } from './core-mock.js'
import { createEngine } from './engine/index.js'

/** @param {Record<string, string|undefined>} env */
const wantsMock = (env) => env.COMMITQUEST_CORE === 'mock' || Object.keys(env).some((k) => k.startsWith('CQ_MOCK_'))

/**
 * @param {{ env?: Record<string, string|undefined>, clock?: import('./ui/clock.js').Clock }} [o]
 * @returns {import('./core-contract.js').Core}
 */
export function createCore(o = {}) {
  const env = o.env ?? process.env
  if (wantsMock(env)) return createMockCore(o)
  return adaptEngine(createEngine({ env }))
}
