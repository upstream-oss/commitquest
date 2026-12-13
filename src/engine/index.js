// @ts-check
/**
 * Public engine factory (#36). The CLI imports only this module and the shared
 * typedefs, never engine internals.
 *
 * `createEngine` returns the real engine (engine.js, #39). Set COMMITQUEST_ENGINE=fake to use the
 * in-memory fake engine instead; COMMITQUEST_FAKE_SCENARIO picks its scenario.
 *
 * Both are imported statically because this factory must stay synchronous. The real engine reads
 * `env`, `clock` and `paths`; the other options are accepted and ignored for now.
 */
import { createRealEngine } from './engine.js'
import { createFakeEngine } from './testing/fake-engine.js'

/** @typedef {import('../shared/contracts.js').Engine} Engine */

/**
 * @typedef {{
 *   paths?: { configDir: string, dataDir: string },
 *   config?: import('../shared/contracts.js').ConfigDTO,
 *   github?: object,
 *   clock?: { now(): Date },
 *   rng?: () => number,
 *   logger?: { debug: Function, info: Function, warn: Function, error: Function },
 *   dataDir?: string,
 *   env?: Record<string, string | undefined>,
 *   keychain?: object,
 * }} EngineOptions
 */

/**
 * Synchronous and side-effect free: no network, no disk.
 * @param {EngineOptions} [options]
 * @returns {Engine}
 */
export function createEngine(options = {}) {
  const env = options.env ?? process.env
  if (env.COMMITQUEST_ENGINE === 'fake') {
    const scenario = /** @type {any} */ (env.COMMITQUEST_FAKE_SCENARIO || 'mid-game')
    return createFakeEngine({ scenario, clock: options.clock, paths: options.paths })
  }
  return createRealEngine({ env, clock: options.clock, paths: options.paths })
}
