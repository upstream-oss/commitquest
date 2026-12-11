# CommitQuest — Module Contracts

> Phase 4 deliverable. The **engine ↔ CLI seam** is the two-person integration contract. If both sides implement exactly this, the work merges without rework.
> Changing anything here requires an ADR and both developers' approval.

---

## 1. Layering

```
┌──────────────────────────────────────────────────────────────┐
│ CLI (Person B)        src/cli, src/ui                         │
│  Commander commands → render models → Ink / plain / JSON      │
└───────────────────────────┬──────────────────────────────────┘
                            │  depends ONLY on Engine interface
┌───────────────────────────▼──────────────────────────────────┐
│ ENGINE (Person A)     src/engine                              │
│  services → domain (pure) → ingest/store/content              │
└───────────────────────────┬──────────────────────────────────┘
                            │
              GitHub API · local journal · content JSON
```

**Hard rules**

- `src/cli/**` and `src/ui/**` **must not** import `src/engine/**` internals, Octokit, `fs`, or the journal. They import only the public factory and DTO typedefs.
- `src/engine/**` **must not** import Ink/React/Commander, print to stdout, call `process.exit`, or read `argv`. It receives everything via parameters/DI.
- Shared types/enums/errors live in `src/shared/**` and are imported by both.
- No business logic in the CLI; no rendering concerns in the engine.

---

## 2. Shared module (`src/shared/**`)

| File | Contents |
|---|---|
| `contracts.js` | JSDoc `@typedef`s for every DTO in `DATA_MODELS.md §5`; `ENGINE_API_VERSION` |
| `errors.js` | `CommitQuestError`, `ErrorCode`, `EXIT_CODES`, `isCommitQuestError` |
| `event-kinds.js` | `ACTIVITY_KINDS`, `AWARD_TYPES`, `SLOTS`, `RARITIES`, `METRICS`, `STAT_KEYS` |
| `version.js` | `SCHEMA_VERSION`, `APP_VERSION` (read from package.json at build/CLI only) |

Both developers own `src/shared/**`; changes require sign-off.

---

## 3. Engine public API

### 3.1 Factory

```js
// src/engine/index.js
/**
 * @param {EngineOptions} [options]
 * @returns {Engine}
 */
export function createEngine(options = {}) {}
```

```ts
EngineOptions = {
  paths?: { configDir: string, dataDir: string },   // default: env-paths + env overrides
  config?: ConfigDTO,                                 // else load/save from paths
  github?: GithubClient,                              // injected fake in tests
  clock?: Clock,                                      // { now(): Date }
  rng?: () => number,                                 // only for non-game randomness
  logger?: Logger,                                    // { debug, info, warn, error } (never stdout)
  dataDir?: string,                                   // content directory (default repo ./data)
  env?: Record<string,string|undefined>,              // for auth resolution/tests
  keychain?: Keychain,                                // injected in tests
}
```

`createEngine` is **synchronous** and does cheap setup only (no network, no disk reads). Disk is read lazily by methods. Auth resolution happens in `init`/`sync`/`auth.*`.

### 3.2 Engine interface (all methods `async`)

Every method **throws `CommitQuestError`** on failure (never returns `{ok:false}`; the CLI builds envelopes). All DTOs are plain JSON-serializable objects (no class instances, no Dates).

```ts
interface Engine {
  readonly apiVersion: 1;

  // ---- onboarding / sync ----
  init(input: InitInput): Promise<InitResult>;
  sync(input?: SyncInput): Promise<SyncResult>;

  // ---- read ----
  getDashboard(): Promise<DashboardDTO>;
  getProfile(): Promise<CharacterDTO>;
  getStats(input?: StatsInput): Promise<StatsDTO>;
  getStatus(input?: StatusInput): Promise<StatusDTO>;
  listQuests(input?: QuestListInput): Promise<QuestDTO[]>;
  getQuest(id: string, input?: QuestPeriodInput): Promise<QuestDTO>;
  listInventory(): Promise<InventoryDTO>;
  getItem(id: string): Promise<ItemDTO>;
  listAchievements(input?: AchievementListInput): Promise<AchievementDTO[]>;
  getAchievement(id: string): Promise<AchievementDTO>;
  listBattles(input?: BattleListInput): Promise<BattleSummaryDTO[]>;
  getBattle(id: string): Promise<BattleDTO>;

  // ---- mutations ----
  claimQuest(input: ClaimQuestInput): Promise<QuestDTO>;
  equipItem(input: EquipInput): Promise<InventoryDTO>;
  unequipItem(input: SlotInput): Promise<InventoryDTO>;

  // ---- auth / config / diagnostics ----
  auth: {
    status(): Promise<AuthStatusDTO>;
    login(input?: LoginInput): Promise<AuthStatusDTO>;
    logout(): Promise<AuthStatusDTO>;
  };
  getConfig(): Promise<ConfigDTO>;
  updateConfig(patch: ConfigPatch): Promise<ConfigDTO>;
  doctor(): Promise<DoctorReport>;
  exportData(): Promise<ExportResult>;   // JSON bundle for backup (no secrets)
}
```

### 3.3 Inputs and results

```ts
InitInput = {
  username?: string;             // default: viewer login
  method?: 'env'|'keychain'|'gh'|'prompt';  // default: auto
  backfillDays?: number;         // default 90, max 365
  includePrivate?: boolean;      // default false
  demo?: boolean;                // seed a local demo character, no network
  overwrite?: boolean;           // default false; refuse if state exists
  onProgress?: (p: SyncProgress) => void;
}

InitResult = SyncResult & { created: true }

SyncInput = {
  mode?: 'incremental'|'backfill'|'full';   // default incremental
  backfillDays?: number;
  includePrivate?: boolean;
  force?: boolean;               // ignore ETag cache
  onProgress?: (p: SyncProgress) => void;
}

SyncProgress = {
  phase: 'auth'|'fetch-events'|'fetch-contributions'|'normalize'|'award'|'battles'|'save'|'done';
  message: string;
  percent?: number;              // 0..100 when known
  counts?: { events?: number; days?: number; newActivities?: number };
}

SyncResult = {
  runId: string;
  startedAt: string;
  finishedAt: string;
  fetched: { events: number; contributionDays: number; pages: number };
  newActivities: number;
  duplicatesSkipped: number;
  xpAwarded: number;
  levelUps: { from: number; to: number }[];
  battles: BattleSummaryDTO[];
  achievements: AchievementDTO[];
  items: ItemDTO[];
  questsCompleted: QuestDTO[];
  character: CharacterDTO;
  coverage: CoverageDTO;
}

StatsInput = { windowDays?: number; explain?: boolean }   // default 30
StatusInput = { period?: 'week'|'month'|'season'|'all' }  // default week
QuestListInput = { type?: QuestType; status?: QuestStatus; includeLocked?: boolean }
QuestPeriodInput = { periodKey?: string }                 // default current
ClaimQuestInput = { questId: string; periodKey?: string; dryRun?: boolean }
EquipInput = { itemId: string; slot?: Slot }
SlotInput = { slot: Slot }
AchievementListInput = { unlocked?: boolean }
BattleListInput = { limit?: number; outcome?: 'win'|'loss' }  // default 10, max 200
LoginInput = { token?: string; useKeychain?: boolean }
ConfigPatch = Partial<ConfigDTO>                          // deep-validated; no secrets
ExportResult = { path: string; bytes: number; createdAt: string }
```

### 3.4 Read behavior when uninitialized

- `getDashboard`, `getProfile`, etc. throw `CQ_NOT_INITIALIZED` (exit 5) with a hint to run `commitquest init`.
- Exception: `auth.status`, `getConfig`, `doctor`, `sync` work pre-init.
- `sync` before init creates a character from the fetched viewer? **No** — throws `CQ_NOT_INITIALIZED`; `init` is the only creator (keeps onboarding explicit).
- `demo: true` `init` works fully offline and sets `coverage.demo = true`; later `sync` can replace/merge (ask user; default refuse unless `--force`).

### 3.5 Mutation semantics

- `claimQuest`: validates active + completed + not claimed + not expired; `dryRun` returns the would-be DTO without writing. Idempotent: re-claiming the same `periodKey` returns `CQ_STATE_CONFLICT` (or the existing claimed DTO if `idempotent: true` is added later).
- `equipItem`: validates ownership, slot compatibility, and unique/equipped rules; swapping an occupied slot unequips the previous item atomically.
- `unequipItem`: validates something is equipped; idempotent no-op returns current inventory (documented).
- All mutations acquire the store lock, append journal entries, update snapshot, release lock.

### 3.6 Concurrency

- Read methods take no lock.
- `init`, `sync`, `claimQuest`, `equipItem`, `unequipItem`, `updateConfig`, `auth.login/logout` take an exclusive lock; on contention throw `CQ_LOCKED` (exit 1) with a "another CommitQuest is running" hint (stale lock auto-cleared after 10 min).
- `sync` MUST be safe to interrupt (`Ctrl+C`): journal tail replay recovers; no partial awards.

---

## 4. Error contract

```ts
type ErrorCode =
  | 'CQ_USAGE' | 'CQ_NOT_INITIALIZED' | 'CQ_ALREADY_INITIALIZED'
  | 'CQ_AUTH_MISSING' | 'CQ_AUTH_INVALID' | 'CQ_SCOPE_MISSING'
  | 'CQ_RATE_LIMIT' | 'CQ_NETWORK' | 'CQ_GITHUB_ERROR'
  | 'CQ_DATA_CORRUPT' | 'CQ_SCHEMA_MIGRATION' | 'CQ_CONTENT_INVALID'
  | 'CQ_LOCKED' | 'CQ_STATE_CONFLICT' | 'CQ_NOT_FOUND'
  | 'CQ_CANCELLED' | 'CQ_UNKNOWN';

class CommitQuestError extends Error {
  code: ErrorCode;
  exitCode: number;              // derived from EXIT_CODES
  hint?: string;                 // actionable next step
  details?: object;              // redacted, JSON-safe
  cause?: unknown;               // never serialized by CLI
}
```

| Code | Exit | Typical cause |
|---|---|---|
| `CQ_USAGE` | 2 | bad flags/args |
| `CQ_NOT_INITIALIZED` | 5 | run `init` |
| `CQ_ALREADY_INITIALIZED` | 5 | state exists; use `--force` |
| `CQ_AUTH_MISSING` / `CQ_AUTH_INVALID` / `CQ_SCOPE_MISSING` | 3 | token missing/invalid/scopes |
| `CQ_RATE_LIMIT` / `CQ_NETWORK` / `CQ_GITHUB_ERROR` | 4 | upstream/network |
| `CQ_DATA_CORRUPT` / `CQ_SCHEMA_MIGRATION` | 6 | local data issues |
| `CQ_CONTENT_INVALID` | 1 | bad `data/**` |
| `CQ_LOCKED` / `CQ_STATE_CONFLICT` / `CQ_NOT_FOUND` | 1 | state conflicts |
| `CQ_CANCELLED` | 130 | Ctrl+C |
| `CQ_UNKNOWN` | 1 | fallback |

**Requirements**

- Engine never logs tokens; `details` must be scrubbed.
- CLI renders `{ code, message, hint, exitCode }`; with `--json`, uses `ErrorDTO`.
- `--verbose` includes a cause chain in **logs**, not in the JSON envelope.
- Exit codes are stable and documented in `README`.

---

## 5. CLI ↔ Engine mapping

`src/cli/main.js` builds the program; each command:
1. Parses options → validates via Commander + Zod.
2. Calls one engine method.
3. Passes the DTO to a **render model** (`src/ui/render-model.js`).
4. Renders (`json` | `plain` | `interactive`).
5. Catches `CommitQuestError` → prints error view → sets exit code.

| Command | Engine call | Default render |
|---|---|---|
| `commitquest` / `dashboard` | `getDashboard` | interactive |
| `init` | `init` | interactive (clack → progress) |
| `sync` | `sync` | progress → summary |
| `profile` | `getProfile` | interactive/plain |
| `stats` | `getStats` | plain table |
| `status` | `getStatus` | plain |
| `quests list` | `listQuests` | table |
| `quests claim <id>` | `claimQuest` | toast |
| `inventory` / `inventory list` | `listInventory` | interactive |
| `inventory inspect <id>` | `getItem` | panel |
| `inventory equip <id>` | `equipItem` | toast |
| `inventory unequip <slot>` | `unequipItem` | toast |
| `achievements [id]` | `listAchievements` / `getAchievement` | interactive/table |
| `battles [id]` | `listBattles` / `getBattle` | table/panel |
| `auth login` | `auth.login` | clack |
| `auth logout` | `auth.logout` | toast |
| `auth status` | `auth.status` | table |
| `config get` / `config set` | `getConfig` / `updateConfig` | plain |
| `doctor` | `doctor` | table |
| `export` | `exportData` | toast |

**Global flags:** `--json`, `--plain`, `--no-color`, `--no-animation`, `--yes`, `--verbose`, `--version`.

**Output envelope (JSON):**

```json
{ "ok": true, "data": {}, "meta": { "appVersion": "0.1.0", "schemaVersion": 1, "generatedAt": "..." }, "error": null }
```

```json
{ "ok": false, "data": null, "meta": { "appVersion": "0.1.0" }, "error": { "code": "CQ_RATE_LIMIT", "message": "...", "hint": "...", "exitCode": 4 } }
```

- No ANSI, no prompts, no stdin reads in `--json`/non-TTY.
- `--json` is per-command data (e.g., `sync` returns `SyncResult`), not a global wrapper for streaming lines.

---

## 6. Internal seams (owned by A, needed by tests)

These are **not** used by the CLI, but define test doubles and future extraction.

### 6.1 GitHub adapter

```ts
interface GithubClient {
  getViewer(): Promise<{ login, id, name, scopes?: string[] }>;
  listEvents(input: { username: string; etag?: string }): Promise<{ events: RawEvent[]; etag?: string; pollInterval?: number; notModified: boolean }>;
  listUserRepos(input: { username: string; includePrivate: boolean }): Promise<RepoInfo[]>;
  fetchContributions(input: { username: string; from: string; to: string }): Promise<ContributionWindow>;
  rateLimit(): Promise<RateLimitInfo>;
}
```

- A fake implementation (`src/engine/testing/fake-github.js`) serves fixtures; no network in tests.
- Adapter normalizes Octokit errors into `CommitQuestError`.
- ETags stored in `cache/github-etags.json`.

### 6.2 Content registry

```ts
interface ContentRegistry {
  monsters: Map<string, Monster>;
  items: Map<string, Item>;
  classes: Map<string, Class>;
  achievements: Map<string, Achievement>;
  quests: Map<string, Quest>;
  fingerprint: string;                 // sha256 of canonical content
  getClass(id): Class;                 // throws CQ_NOT_FOUND
  getItem(id): Item;
  getMonster(id): Monster;
}
```

- Loaded once per engine instance (lazy); validation errors throw `CQ_CONTENT_INVALID` with file + path details.
- Filename-derived IDs; duplicate IDs are an error.

### 6.3 Store

```ts
interface Store {
  loadState(): Promise<State | null>;             // null if uninitialized
  loadJournalTail(afterSeq: number): Promise<JournalEntry[]>;
  append(entries: JournalEntry[]): Promise<void>; // assigns seq, dedupes by id
  saveState(state: State): Promise<void>;         // atomic
  withLock<T>(fn: () => Promise<T>): Promise<T>;
  hasId(id: string): boolean;
}
```

- `append` is idempotent by `id`; duplicates are skipped (not errors) and reported.
- `withLock` re-entrancy is not supported; nested calls must use the internal unlocked variant.

---

## 7. Fake engine (for Person B, from day one)

Person A ships `src/engine/testing/fake-engine.js` + fixtures **at the start of Week 1** so Person B is never blocked.

```js
import { createFakeEngine } from './testing/fake-engine.js';
const engine = createFakeEngine({ scenario: 'mid-game' }); // 'new' | 'mid-game' | 'end-game' | 'corrupt'
```

- Implements the **full** `Engine` interface with in-memory data.
- Scenarios are deterministic; same output every run.
- Supports latency simulation (`latencyMs`) and error injection (`failNext('CQ_RATE_LIMIT')`) for UI states.
- `COMMITQUEST_ENGINE=fake` lets the real CLI run against it without code changes.
- Contract tests (`src/engine/testing/contract.js`) run the same assertions against real and fake engines; both must pass.
- Fixtures live in `tests/fixtures/` and are shared.

**Contract tests cover:** every method returns schema-valid DTOs; uninitialized behavior; error codes; mutation idempotency; lock conflicts; empty states.

---

## 8. Render-model seam (owned by B)

```ts
// src/ui/render-model.js (pure, no I/O)
buildDashboardView(dto: DashboardDTO, opts: { width, color, unicode, animation }): DashboardView
buildProfileView(dto: CharacterDTO, opts): ProfileView
buildBattleView(dto: BattleDTO, opts): BattleView
buildInventoryView(dto: InventoryDTO, opts): InventoryView
buildQuestView(dto: QuestDTO[], opts): QuestView
buildAchievementView(dto: AchievementDTO[], opts): AchievementView
buildSyncView(p: SyncProgress, opts): SyncView
buildErrorView(e: ErrorDTO, opts): ErrorView
```

- Returns a **plain object** (strings + arrays), no ANSI.
- `src/ui/plain/render.js` turns a view into text.
- `src/ui/ink/screens/*` turns a view into components.
- Both paths use the same view → consistent content; snapshots test the plain path.

---

## 9. Config contract

```ts
ConfigDTO = {
  schemaVersion: 1,
  username: string | null,
  timezone: 'system' | string,          // IANA when explicit
  scope: { includePrivate: boolean, repos: { mode: 'all'|'include'|'exclude', list: string[] } },
  backfill: { days: number },           // 0..365
  sync: { auto: boolean, staleAfterMinutes: number, maxPages: number },
  gameplay: {
    streakActivity: 'any' | 'commits',
    commitDailySoftCap: number,         // default 20 commits at full XP
    commitDailyHardCap: number,         // default 40 commits/day (beyond = 0)
    focusedAt: number,                  // default 7
    maxStreakMultiplier: number         // default 2.0
  },
  display: { color: 'auto'|'always'|'never', unicode: 'auto'|'always'|'never', animation: boolean, width: 'auto'|number },
}
```

- `ConfigPatch` is deep-merged and validated; unknown keys are rejected (`CQ_USAGE`).
- Secrets are **not** in config; auth is separate.
- Config changes never rewrite history.

---

## 10. Versioning & compatibility

- `ENGINE_API_VERSION = 1` is exported by the engine and checked by the CLI at startup (same repo, but guards accidental drift and future plugin use).
- Journal/state `schemaVersion` evolve via migrations (§DATA_MODELS §8).
- DTOs are additive-only within an `ENGINE_API_VERSION`; removing/renaming fields requires a bump and both devs.
- Game rule changes that affect future awards bump `rulesVersion`; historical awards keep their value and version.

---

## 11. Definition of Done for the seam

- `createFakeEngine` passes the shared contract test suite.
- Real engine passes the same suite (with fakes for GitHub/clock/keychain).
- CLI runs end-to-end against the fake engine: `init → dashboard → sync → profile → quests claim → inventory equip → battle view → doctor` via `COMMITQUEST_ENGINE=fake`.
- No engine import of UI/Commander; no CLI import of engine internals/journal/Octokit (enforced by review + a lint `no-restricted-imports` rule).
