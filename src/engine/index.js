// @ts-check
/**
 * Public engine factory (#36). The CLI imports only this module and the shared
 * typedefs, never engine internals.
 *
 * The real engine isn't implemented yet (tracked in #39), so `createEngine` returns a
 * stub whose methods reject with CQ_UNKNOWN. Set COMMITQUEST_ENGINE=fake to use the
 * in-memory fake engine instead; COMMITQUEST_FAKE_SCENARIO picks its scenario.
 *
 * The fake is imported statically because this factory must stay synchronous. The stub
 * reads only `env`, `clock` and `paths`; the other options are accepted for the real
 * engine and ignored for now.
 */
import { ENGINE_API_VERSION, ENGINE_AUTH_METHODS, ENGINE_METHODS } from '../shared/contracts.js'
import { CommitQuestError } from '../shared/errors.js'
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

/** @param {string} name */
function notImplemented(name) {
  return async () => {
    throw new CommitQuestError('CQ_UNKNOWN', `The engine is not implemented yet (${name}).`, {
      hint: 'Set COMMITQUEST_ENGINE=fake to try the CLI with sample data.',
      details: { method: name },
    })
  }
}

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
  const methods = Object.fromEntries(ENGINE_METHODS.map((name) => [name, notImplemented(name)]))
  const auth = Object.fromEntries(ENGINE_AUTH_METHODS.map((name) => [name, notImplemented(`auth.${name}`)]))
  return /** @type {Engine} */ (/** @type {unknown} */ ({ apiVersion: ENGINE_API_VERSION, ...methods, auth }))
}
