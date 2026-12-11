# CommitQuest — CLI Implementation Notes (Person B)

> **Superseded for the terminal UX (2026-12-06).** The CLI was rebuilt to the Person B UX spec: spec command set,
> `src/core-contract.js` + mock core, screens in `src/screens`, design system in `src/ui`, tests in `test/`.
> Engine mapping and contract gaps now live in [`../contract-requests.md`](../contract-requests.md); manual QA in
> [`../cli-qa.md`](../cli-qa.md). The sections below describe the earlier Engine-based foundation and are kept for history.

> Status of Person B's track against `IMPLEMENTATION_ROADMAP.md`, the contract gaps found while implementing,
> what is blocked on Person A, and the ready-to-start UX plan. Authoritative contracts remain
> `architecture/MODULE_CONTRACTS.md` and `architecture/DATA_MODELS.md`; this file records the current state of the code.
> Last updated: 2026-12-06.

---

## 1. Verified starting state (before this work)

| Area | Found in repo | Classification |
|---|---|---|
| `src/index.js` | 8-line "Coming Soon" placeholder | MISSING (CLI) |
| `src/shared/**` | absent | MISSING |
| `src/engine/**`, fake engine, contract tests | absent | MISSING (Person A, roadmap Week 0) |
| Tests | none; `npm test` = `scripts/validate.js` only | MISSING |
| Dependencies / lockfile | none | MISSING |
| CI | `data/**`-only trigger, Node 20, Ubuntu only | BROKEN for code PRs |
| Upstream reconciliation / PR #24 (`INTEGRATION_PLAN §3`) | not done; `origin` is a fork, no `upstream` remote | Person A / both |

---

## 2. What is implemented (non-UX)

| Roadmap item (Person B) | Files | Status |
|---|---|---|
| Bin shim: Node ≥ 22 guard, SIGINT → abort → exit 130 | `src/index.js` | Done |
| Commander program, global flags, command registry (one file per command) | `src/cli/main.js`, `src/cli/commands/*.js` | Done |
| All PRD §10 commands routed to exactly one engine call (dashboard auto-sync excepted) | `src/cli/commands/*.js` | Done (against stub) |
| Output-mode resolution: `--json` / `--plain` / non-TTY / `TERM=dumb` / `CI` / `NO_COLOR` / `FORCE_COLOR` / `NO_ANIMATION` | `src/cli/output.js` | Done |
| JSON envelope (`MODULE_CONTRACTS §5`) for success **and** errors | `src/cli/output.js` | Done |
| Error → `ErrorDTO` → exit code; Commander parse errors → `CQ_USAGE`/2; unknown errors → `CQ_UNKNOWN`/1 | `src/cli/errors.js` | Done |
| Secret redaction on every output path (token formats, `Authorization`, `GITHUB_TOKEN`/`GH_TOKEN` values, secret-named keys) | `src/cli/redact.js` | Done |
| `--verbose`: cause chain to stderr only, redacted | `src/cli/errors.js` | Done |
| Command-level validation (ranges, enums, kebab-case content IDs, journal IDs, period keys, GitHub logins) | `src/cli/validate.js` | Done |
| `config get/set`: dotted keys → `ConfigPatch`, value parsing, secret/read-only key rejection | `src/cli/config-keys.js`, `commands/config.js` | Done |
| `auth login --with-token` (stdin, never argv), `--no-keychain` | `commands/auth.js` | Done |
| Default command = dashboard; auto-sync only when interactive + `sync.stale` + `config.sync.auto`; recoverable failures fall back to cached data | `commands/dashboard.js` | Done |
| Engine loader: `COMMITQUEST_ENGINE=fake` → `createFakeEngine`, else `createEngine`; lazy import; `apiVersion` + method-presence guard; typed error if engine missing | `src/cli/engine.js` | Done; waiting on Person A modules |
| Shared contract modules (transcribed from docs, no new DTO fields) | `src/shared/{errors,event-kinds,version,contracts}.js` | Done; **needs Person A sign-off** (§4) |
| Tooling: ESLint flat config with seam rules, Prettier, `tsc --noEmit` (checkJs, strict) | `eslint.config.js`, `.prettierrc.json`, `tsconfig.json` | Done |
| CI: all paths, {ubuntu, macos, windows} × Node {22, 24}; lint, format, typecheck, validate, unit; e2e job; `npm pack` content check | `.github/workflows/validate.yml` | Done (not yet run on GitHub) |
| Packaging: `engines.node >=22`, `files` whitelist, scripts | `package.json` | Done; `npm pack --dry-run` verified locally |
| README: Node 22, dev checks, CLI reference, JSON envelope, exit codes | `README.md` | Done |

### 2.1 Interim human output

Non-JSON modes currently print the DTO as indented JSON through a single seam (`src/cli/render.js`, `interimRender`).
This is a deliberate placeholder so every command is usable and testable before UX work starts. It is replaced
by `src/ui/**` (§6) without touching command modules: `run(argv, { render })` / the default in `main.js`.

### 2.2 Temporary stub engine

`tests/support/stub-engine.js` is a **test-only** stand-in (allowed by `TWO_PERSON_WORK_SPLIT §7`) with canned,
DTO-shaped data and no game rules. It is not shipped (`files` whitelist) and is not `createFakeEngine`.
Delete it, and point e2e at `COMMITQUEST_ENGINE=fake src/index.js`, once Person A's fake engine lands.
Tests that need the fake engine are already written and skip automatically until
`src/engine/testing/fake-engine.js` exists.

---

## 3. Tests (actual results, 2026-12-06, Node 24.21.0, Windows 11)

| Command | Result |
|---|---|
| `npm run lint` | 0 errors; 5 `no-unused-vars` warnings, all in Person A's `scripts/validate.js` (scoped to warn until the Ajv rewrite) |
| `npm run format:check` | pass (scope: `src`, `tests`, `eslint.config.js`) |
| `npm run typecheck` | pass |
| `npm test` (validate + unit) | content: all valid; unit: 119 tests, 118 pass, 0 fail, 1 skipped (fake-engine check) |
| `npm run test:e2e` | 11 tests, 10 pass, 0 fail, 1 skipped (fake-engine check) |

Coverage of the suites:

- **Routing table:** every command/flag combination → exact engine method + contract input, envelope shape, no ANSI, empty stderr.
- **Exit codes:** every `ErrorCode` in JSON and plain modes; uninitialized (5), already initialized (5), claim conflict (1).
- **Usage errors (23 cases):** each → `CQ_USAGE`/2 with a hint and no mutating engine call; hint names the command path.
- **Security:** token never echoed from stdin, env, error message/hint/details/cause, or `--verbose`; path-like IDs rejected.
- **Behavior:** help/version are lazy (engine never constructed); auto-sync matrix; abort → 130; factory failure → typed error.
- **Boundaries:** no `fs`/Octokit/journal/engine-internal imports in `src/cli`; `src/shared` imports no layer; engine (when present) imports no CLI/UI libraries.
- **Subprocess:** real bin `--version`/`--help`/usage/missing-engine; stub-backed flows, exit-code table, `NO_COLOR`/`TERM=dumb`.

Not yet covered (needs Person A or UX): contract suite vs. real/fake engine, real persistence across processes
(`sync` twice → `newActivities: 0`), real Ctrl+C mid-sync journal consistency, golden/snapshot tests.

---

## 4. Contract gaps and discrepancies (need RFC per `TWO_PERSON_WORK_SPLIT §3`)

No shared contract was changed. Each gap is handled conservatively in the CLI and listed here for decision.

| ID | Gap | Current CLI behavior | Proposed resolution |
|---|---|---|---|
| RFC-B1 | PRD §10 / FR-DOC-1: `doctor [--repair] [--redact]`, but `Engine.doctor()` takes no input. | Flags registered; using them → `CQ_USAGE` "not available yet". | Additive: `doctor(input?: { repair?: boolean, redact?: boolean })`. |
| RFC-B2 | PRD §10: `export [--out <file>]`, but `exportData()` takes no input. | `--out` → `CQ_USAGE`; engine picks the path. | Additive: `exportData(input?: { path?: string })`. |
| RFC-B3 | PRD §10 global `--timezone <IANA>`: no per-invocation override in the API; `EngineOptions.config` replaces config wholesale. | Not registered. | Additive `EngineOptions.overrides?: { timezone?: string }`, or a `timezone` field on read inputs. |
| RFC-B4 | PRD §10 lists `--include-private` / `--backfill-days` as **global**; only `InitInput`/`SyncInput` accept them. | Registered on `init` and `sync` only. | Update PRD §10 to "init/sync flags" (doc-only). |
| RFC-B5 | FR-JSON-2: "mutations support `--dry-run`", but only `ClaimQuestInput.dryRun` exists. | `--dry-run` on `quests claim` only. | Additive `dryRun` on `EquipInput`/`SlotInput`/`ConfigPatch` path, or narrow FR-JSON-2 to claim. |
| RFC-B6 | Fake-engine scenario selection via env is undocumented; §7 also lists `latency`/`error` scenarios in the roadmap but not in `MODULE_CONTRACTS §7`. | CLI reads `COMMITQUEST_FAKE_SCENARIO` (default `mid-game`; allowed `new\|mid-game\|end-game\|corrupt`). | Document the env var in `MODULE_CONTRACTS §7`; align scenario lists. |
| RFC-B7 | `doctor` exit code when `report.ok === false` is unspecified. | Exit 0 (report delivered). | Decide: 0 vs. 1 for failed checks. |
| RFC-B8 | `auth login` without a token in a TTY should prompt (clack, UX); contract `InitInput.method: 'prompt'` exists, login has no equivalent. | Calls `auth.login({})`; engine resolves env → keychain → gh. | Prompt is CLI-side (UX phase); pass the token via `LoginInput.token`. No contract change. |

Additive helpers added to shared modules (non-breaking; please review):
`ENGINE_METHODS`, `ENGINE_AUTH_METHODS` (contracts.js), `isErrorCode` (errors.js),
`STATUS_PERIODS`, `QUEST_STATUSES`, `BATTLE_OUTCOMES`, `SYNC_MODES`, `CONTENT_ID_PATTERN` (event-kinds.js).
`ACTIVITY_KINDS`, `AWARD_TYPES` and `METRICS` are intentionally left for Person A.

Shared files touched (both must approve): `src/shared/**`, `package.json` + `package-lock.json`, `tsconfig.json`,
`eslint.config.js`, `.prettierrc.json`, `.github/workflows/validate.yml`.

Dependencies added (all in the ADR register): runtime `commander`; dev `eslint`, `@eslint/js`, `globals`,
`prettier`, `typescript` (5.x), `@types/node`. Zod (ADR-007) was not added to the CLI: Commander parsers cover CLI
option validation, and DTO/config Zod schemas are Person A's.

---

## 5. Blocked on Person A

| Dependency | Unblocks | CLI readiness |
|---|---|---|
| `src/engine/testing/fake-engine.js` (`createFakeEngine`, scenarios, `failNext`, `latencyMs`) | `COMMITQUEST_ENGINE=fake` for every command; delete stub; Week 0 gate | Loader + skipped tests ready |
| `src/engine/index.js` (`createEngine`, `apiVersion: 1`) | Real runs; M1 vertical slice | Loader + guard ready |
| Contract test suite (`tests/contract/**`) | Seam DoD (`MODULE_CONTRACTS §11`) | Stub already conforms to DTO shapes |
| Sign-off on `src/shared/**` + RFC-B1…B7 | Contract freeze (M0) | — |
| `scripts/validate.js` Ajv rewrite | Remove the lint warning override for `scripts/**` | — |
| Engine lock release on process exit (SIGINT) | Clean Ctrl+C (`SYSTEM_ARCHITECTURE §6`) | CLI aborts and exits 130 |
| Upstream merge + PR #24 handling (`INTEGRATION_PLAN §3`) | Repo reconciliation | Needs `upstream` remote |

Remaining non-UX Person B items that need the above or GitHub access: run CI on GitHub and fix any OS-specific
failures; branch protection; cross-platform manual QA with a real engine; `npm pack` → install-from-tarball
smoke on 3 OSes (M4); verifying the npm package name.

---

## 6. UX work: ready, NOT started (awaiting explicit authorization)

### 6.1 Inventory

| # | Task | Roadmap week | Depends on |
|---|---|---|---|
| U1 | Theme tokens, symbols, Unicode/width capability detection | 0 | `output.js` caps (done) |
| U2 | `src/ui/render-model.js`: `build{Dashboard,Profile,Battle,Inventory,Quest,Achievement,Sync,Error}View` (pure) | 0–2 | Contract DTOs (done) |
| U3 | Plain renderers (`src/ui/plain/render.js`) replacing `interimRender` | 0 | U1, U2 |
| U4 | Golden snapshot harness (40/80/120 × color × unicode × animation) | 0 | U3 |
| U5 | clack onboarding (Begin / Demo / Manual), auth prompt (RFC-B8), confirmations (`--yes`) | 0–1 | fake engine for realistic flow |
| U6 | Ink dashboard / profile / stats / status screens | 1 | U2, Ink + React deps |
| U7 | Sync progress (`onProgress` → `buildSyncView`), level-up/loot toasts | 1, 3 | engine `onProgress` |
| U8 | Inventory / quests / achievements screens, keyboard nav, empty/loading/error states | 2 | U6 |
| U9 | Narrow layouts, ASCII fallback, `--no-animation` path | 2 | U1, U4 |
| U10 | Battle reveal screen, reduced-motion path | 3 | `BattleDTO` from real/fake engine |
| U11 | Styled error views + error copy | 1–4 | U2 (`buildErrorView`) |
| U12 | A11y audit, cross-terminal QA, demo GIF, docs screenshots | 4–5 | all above |

### 6.2 Proposed sequence

U1 → U2 → U3 + U4 (plain path and goldens first; these replace the interim renderer) → U11 → U5 →
U6 → U7 → U8 + U9 → U10 → U12. Ink is lazy-imported only on the interactive path, so `--json`/`--plain` stay fast.

### 6.3 Acceptance criteria (from PRD §8.10 / TESTING_STRATEGY §7)

- Every command has a plain render; `--plain` output contains no ANSI and passes goldens at 40/80/120 columns.
- Dashboard matches the PRD mockup at 80 columns; narrow mode at 40.
- No meaning carried by color alone; `NO_COLOR`, `TERM=dumb` and no-Unicode variants pass the snapshot matrix.
- Interactive screens: `j/k`/arrows, Enter, `Esc`/`q`, `?`; selection bounds; no crash at tiny widths; cursor restored on exit or error.
- Each empty, loading and error state has copy plus a next command.
- `--json` output unchanged by UX work (existing envelope tests must stay green).

### 6.4 Dependencies UX will add (ADR-003 register)

`ink`, `react`, `@clack/prompts`, `chalk`, `string-width`, `boxen`, `cli-table3`, `ora`; dev `ink-testing-library`.
