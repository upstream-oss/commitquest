// @ts-check
/**
 * Version constants. Owned by both developers.
 * APP_VERSION is read via createRequire (no JSON-module warning, no fs).
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
/** @type {{ version: string }} */
const pkg = require('../../package.json')

/** Persisted state/journal schema version. */
export const SCHEMA_VERSION = 1

/** Package version for `--version` and the JSON envelope `meta`. */
export const APP_VERSION = pkg.version
