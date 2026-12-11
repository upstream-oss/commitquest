# CommitQuest — Technology Decisions (ADRs)

> Phase 4 deliverable. Each decision is an ADR: context → options → decision → consequences → status.
> These decisions are **binding** for both developers unless superseded by a new ADR approved by both.

---

## ADR-000: Decision process

- Any decision that changes a **shared contract** (types, event kinds, persistence format, engine API, exit codes) requires an ADR in this file and sign-off from **both** developers.
- Decisions are immutable once accepted; changes are new ADRs that supersede old ones.
- Every dependency addition needs a justification paragraph.

---

## ADR-001: Language & runtime — JavaScript ESM + JSDoc, Node ≥ 22

**Context:** The repo is plain ESM JavaScript (`"type": "module"`), no build step, no dependencies. We need type safety across two developers without adding a compile step that slows iteration or complicates `npx`.

**Options**

1. **TypeScript** — best types, but adds build/tsconfig/`tsx`/publish complexity and a second language for JSON content contributors.
2. **JS + JSDoc + `checkJs`** — editor-grade types via `// @ts-check` and `tsconfig.json` with `checkJs`, no build step, runtime validation via Zod.
3. **Plain JS** — simplest, weakest contracts.

**Decision:** **Option 2.** ESM JavaScript, JSDoc `@typedef`/`@param` in `src/shared/contracts.js`, `tsconfig.json` with `allowJs`, `checkJs`, `noEmit` for editor/CI type checking. Runtime validation of config/state/content via Zod/Ajv. Target **Node ≥ 22 LTS** (Node 18/20 are EOL by 2026); add `engines` and document it.

**Consequences**

- No build step; `npx commitquest` works from source.
- Types are enforced by `tsc --noEmit` in CI, not at runtime.
- If the team later wants TS, migration is incremental (rename + annotations) and non-breaking for content.
- Must keep JSDoc contracts in sync; PR review enforces.

**Status:** Accepted.

---

## ADR-002: Command parsing — Commander

**Context:** Need nested commands, global flags, help, version, and consistent error/exit handling.

**Options:** Commander (mature, tiny, great help), yargs (powerful, heavier), oclif (plugins, heavy), cac (minimal).

**Decision:** **Commander**. Add a thin `src/cli/commands/*` registry so every command shares the same flag set (`--json`, `--plain`, `--no-color`, `--yes`, `--verbose`) and the same error→exit mapping.

**Consequences:** Fast to build, stable help output, easy tests (`program.parseAsync`). Plugin architecture deferred.

**Status:** Accepted.

---

## ADR-003: Terminal UI — hybrid Ink + pure renderers + clack prompts

**Context:** We need a genuinely game-like UI, but also scriptability, accessibility, and testability. Full-screen-only would break pipes/CI.

**Options**

1. **Ink everywhere** — consistent component model, but heavy for one-shot output and awkward in non-TTY.
2. **blessed/neo-blessed** — rich widgets, but original unmaintained and forks risky.
3. **Pure ANSI only** — light, but building live keyboard-driven screens is costly.
4. **Hybrid** — Ink for interactive game screens, pure string renderers for `--plain`/pipes/snapshots, `@clack/prompts` for onboarding/auth flows.

**Decision:** **Option 4.**

- Interactive commands (dashboard, profile, battle, inventory, quests, achievements, sync) → **Ink** components.
- All data flows through a **pure render model** (`src/ui/render-model.js`) so plain output and snapshots share the same content.
- Onboarding/auth prompts → **@clack/prompts** (never mixed with Ink in the same render loop).
- `--plain`/`--json`/non-TTY → pure renderer (chalk/boxen/cli-table3), no Ink import needed.

**Consequences:** Two rendering paths to keep in sync, mitigated by the shared render model and golden tests. Conditional import of Ink keeps plain/`--json` fast and dependency-light at runtime. Respect `NO_COLOR`, `TERM=dumb`, `CI`, `--no-animation`.

**Status:** Accepted.

---

## ADR-004: GitHub access — Octokit REST + GraphQL with throttling/retry

**Context:** The current fetcher uses raw `fetch`, limited pagination, no ETag/backoff/timeouts, and discards useful fields. We need reliable REST events + GraphQL contribution history, rate-limit handling, and private-scope support.

**Options**

1. **Raw `fetch`** — zero deps, full control, but we re-implement pagination, retries, throttling, auth.
2. **Octokit REST + GraphQL** — official, pagination helpers, typed endpoints, plugins.
3. Octokit + `plugin-throttling` + `plugin-retry` — adds automatic backoff/rate-limit awareness.

**Decision:** **Option 3.** Use `@octokit/rest` + `@octokit/graphql` + `@octokit/plugin-throttling` + `@octokit/plugin-retry`. Respect `ETag`/`If-None-Match`, `X-Poll-Interval`, `X-RateLimit-*`, `Retry-After`. Set `X-GitHub-Api-Version`. Add request timeouts via `AbortController`.

**Consequences**

- More dependencies (official, well-maintained) but far less custom network code.
- We keep an adapter boundary (`src/engine/ingest/github/`) so the engine never imports Octokit directly; tests inject a fake client.
- Raw-fetch fallback not needed.

**Status:** Accepted.

---

## ADR-005: Persistence — append-only JSONL ledger + atomic JSON snapshot

**Context:** We must never double-award XP, survive crashes/restarts, support offline reads, and keep data inspectable. Two developers need an obvious source of truth.

**Options**

1. **SQLite (`better-sqlite3`)** — transactions, indices, robust; but native builds complicate Windows/CI and `npx`.
2. **Single JSON state file** — simple, but a crash mid-write can corrupt and there is no audit trail.
3. **JSONL append-only ledger + atomic snapshot** — crash-safe audit log, idempotent awards, no native deps; compaction later.
4. **`conf`/lowdb** — convenience wrappers, weaker transactional story.

**Decision:** **Option 3.**

- `ledger/events-YYYYMM.jsonl`: one immutable award/activity row per line, each with a unique `activityId` and `awardId`.
- `state.json`: snapshot (character, inventory, equipment, unlocks, quest claims, buffs, battles, counters, coverage) written atomically (temp file + `rename`), with `state.json.bak`.
- Source of truth = ledger + unlocks; snapshot is a materialized view with `lastLedgerSeq`. On startup, replay any ledger tail newer than the snapshot.
- File lock (`.lock`) prevents concurrent runs; stale lock timeout 10 min.
- `schemaVersion` + sequential migrations run before load, after a backup.
- No native modules.

**Consequences:** Excellent idempotency and debuggability. Memory-loading all award IDs is fine for a 1-year scope; if ledgers grow, add an index/compaction in v1.x. No SQL queries, but our access patterns are sequential.

**Status:** Accepted.

---

## ADR-006: Secrets — OS keychain, env, and `gh` fallback

**Context:** Tokens must never be printed or committed.

**Options**

1. Plaintext config file — insecure.
2. OS keychain (`keytar` is archived; `@napi-rs/keyring` is a modern candidate) — best UX.
3. Environment variable `GITHUB_TOKEN` — zero storage, standard in CI.
4. Reuse `gh auth token` — zero storage for developers who already use `gh`.

**Decision:** Auth resolution order: **`GITHUB_TOKEN` env → OS keychain → `gh auth token` (if `gh` installed) → offline/demo mode.** `commitquest auth login` stores to the OS keychain when available (after a P0 spike validates `@napi-rs/keyring` on all three OSes). If keychain is unavailable, store a **0600** file with a loud warning, or require env. Never log/print the token; scrub errors. `auth logout` removes keychain entry.

**Consequences:** Great DX with escape hatches. The keychain dependency is optional (only loaded on login/store). Fine-grained scopes must be documented and validated by `doctor`.

**Status:** Accepted; keychain library choice pending P0 spike (fallback: env-only).

---

## ADR-007: Validation — Zod for app state, Ajv for authored content

**Context:** Existing JSON Schemas are hand-enforced by a duplicate validator; app config/state also need validation.

**Decision:**

- **Ajv** validates `data/**` against `data/schemas/*.schema.json` (draft-07) plus a semantic pass (IDs, uniqueness, cross-references).
- **Zod** validates config, persisted state on load, CLI options where useful, and DTO shapes in tests.
- Keep `npm test` as the single entry point that runs both + engine tests.

**Consequences:** No duplicated rules; content contributors get real schema errors. Must add `id`/`slug` additively and migrate existing files.

**Status:** Accepted.

---

## ADR-008: Testing — `node:test` + coverage, DI-first, Ink testing library

**Context:** Need fast, deterministic, cross-platform tests without a heavy runner.

**Decision:**

- Runner: **`node:test`** (built-in), `node --test`, coverage via Node's built-in coverage (or `c8` if thresholds are easier).
- **Dependency injection** everywhere: `clock`, `rng`, `fetch`/GitHub client, `paths`, `logger`. No network/clock/randomness in unit tests.
- UI: **`ink-testing-library`** for Ink; golden snapshots for pure renderers.
- HTTP contract tests: recorded sanitized fixtures + `nock`/MSW (optional dev dependency).
- CI matrix: Windows/macOS/Ubuntu × Node 22/24.

**Consequences:** Zero runner config, deterministic tests. Must design modules with injectable deps (enforced by contract review).

**Status:** Accepted.

---

## ADR-009: Determinism — seeded PRNG + canonical hashing

**Context:** Combat and loot must be reproducible/testable and explainable; `Math.random()` is not.

**Decision:** Use a stable string hash (e.g., FNV-1a/SHA-256 truncated) of a stable ID (`prId`, `awardId`) → seed a **mulberry32** PRNG. All battle rounds, monster selection, and loot rolls use that seeded RNG. Store `seed` in the battle record. Never use `Math.random()` in game logic (only in tests to generate scenarios).

**Consequences:** Same PR → same result forever; replays and golden tests work. Changing algorithm requires a `combatRulesVersion` in records to avoid rewriting history.

**Status:** Accepted.

---

## ADR-010: Time & timezones — explicit local-day math

**Context:** Streaks and daily quests depend on "day" boundaries; developers are global.

**Decision:** Timestamps stored as ISO-8601 UTC. A `localDate(instant, timezone)` helper uses `Intl.DateTimeFormat` (IANA zone) to derive the local `YYYY-MM-DD`. Default timezone = system timezone, overridable in config (`timezone`) and per-command. Daily quest keys/streak days use local dates. Never use the process's ambient timezone implicitly in domain code.

**Consequences:** Correct streaks; tests must pass an explicit timezone. Avoid adding a heavy date library unless `Intl` proves insufficient.

**Status:** Accepted.

---

## ADR-011: Logging, telemetry, privacy

**Decision:** **No telemetry** in v1. Logs are local (`logs/commitquest.log`), rotating, redact tokens and (by default) private repo names unless `--verbose`. `commitquest doctor --redact` produces a shareable report. All network calls are GitHub-only. Data stays on disk.

**Status:** Accepted.

---

## ADR-012: Lint/format & CI

**Decision:** **ESLint (flat config) + Prettier** (or Biome as a single-tool alternative if both devs prefer; default ESLint+Prettier for ecosystem compatibility). CI runs on all pushes/PRs (not just `data/**`): lint, `tsc --noEmit`, content validation, unit tests, coverage gate, and a cross-OS matrix. Conventional Commits enforced by review (optional commitlint later).

**Status:** Accepted.

---

## Dependency register (initial)

| Package | Purpose | Justification |
|---|---|---|
| `commander` | CLI parsing | Mature, small, great help/exit UX |
| `ink`, `react` | Interactive TUI | Maintained, testable, game screens |
| `@clack/prompts` | Onboarding/auth prompts | Beautiful, safe cancel/validation |
| `chalk` | Color | De-facto, truecolor/256, ESM |
| `string-width` | Width | Correct CJK/emoji layout |
| `boxen`, `cli-table3` | Plain panels/tables | Stable, simple |
| `ora` | Spinners | Reliable progress |
| `zod` | Runtime validation | Config/state/DTO safety |
| `ajv` | JSON Schema validation | Reuse existing content schemas |
| `@octokit/rest`, `@octokit/graphql`, `@octokit/plugin-throttling`, `@octokit/plugin-retry` | GitHub | Official, rate-limit/retry support |
| `env-paths` | OS dirs | Correct per-platform paths |
| `write-file-atomic` | Atomic snapshot | Crash safety |
| `proper-lockfile` (or custom) | Concurrency lock | Prevent double sync |
| `@napi-rs/keyring` (optional) | OS keychain | Secure token storage (verify in P0) |
| `eslint`, `prettier` | Dev | Code quality |
| `ink-testing-library` | Dev | UI tests |
| `nock`/`msw` | Dev | HTTP contract tests |

**Budget:** keep runtime direct deps ≤ ~14; justify every addition.
