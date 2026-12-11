# Engine API reference

The contract between the CLI and the engine (#36). Types live in `src/shared/contracts.js`, error codes and exit codes in `src/shared/errors.js` (PRD §13). The fake engine (`src/engine/testing/fake-engine.js`) implements everything below, and the contract suite (`src/engine/testing/contract.js`) checks it. The real engine must pass the same suite.

## Rules for every method

- Methods are `async`. On failure they **throw a `CommitQuestError`**; they never return `{ ok: false }`.
- DTOs are plain JSON: camelCase, no `Date`, no `undefined`, no class instances. Callers can't change engine state through a returned DTO.
- **A call that throws before its commit point changes no state.** The commit point is the durable journal
  append. If a call fails after it (for example, writing the snapshot fails), the appended facts stay and the
  next run replays them from the journal (PRD section 7.6). Ids are stable, so a retry never records them twice.
- Caller code that runs inside a call (`onProgress`) cannot write: a write started from it is refused with
  `CQ_LOCKED`. An error it throws reaches the caller as a `CommitQuestError` (`CQ_UNKNOWN` unless it already is
  one). `onProgress` is synchronous: to cancel, throw from it (or abort the signal, in the real engine). A
  promise it returns is never awaited and its rejection is ignored, so an async handler cannot cancel a call.
- Bad input is `CQ_USAGE`. Flags (`overwrite`, `demo`, `force`, `includePrivate`, `dryRun`, `includeLocked`, `unlocked`) must be real booleans; `"false"` is rejected, not treated as true.
- Mutating methods take the store lock and throw `CQ_LOCKED` if another process holds it. Reads take no lock.
- `createEngine` is synchronous and does no I/O. Until the real engine lands, every method of the stub rejects with `CQ_UNKNOWN`.

## Before init, and when the save is damaged

| State | Works | Everything else throws |
|---|---|---|
| No character yet | `init`, `auth.*`, `getConfig`, `updateConfig`, `doctor` | `CQ_NOT_INITIALIZED` (exit 5, hint: run `commitquest init`) |
| Damaged save | `init` with `overwrite`, `auth.*`, `getConfig`, `updateConfig`, `doctor` | `CQ_DATA_CORRUPT` (exit 6) |

**Decision: `sync` is not allowed before `init`.** It throws `CQ_NOT_INITIALIZED` like the other reads. Issue #36 lists `sync` among the operations allowed before init; this contract narrows that, for these reasons:

- `init` is the only way to create a character. It is where the username, the backfill window and the private-activity choice are set. A `sync` with no character would have to guess all three, so it would become a second, silent `init`.
- A sync updates an existing character. Running it on nothing has no meaningful result to report.
- The CLI gets one clear next step: `CQ_NOT_INITIALIZED` carries the hint to run `commitquest init` (exit 5).

The fake engine and the contract suite already enforce this, so the real engine is held to it too. Changing it later means updating this table, the fake's pre-init guard and the contract test together.

## Methods

| Method | Input | Returns | Throws (besides `CQ_USAGE`, `CQ_LOCKED` where it writes) |
|---|---|---|---|
| `init` | `username`, `method`, `backfillDays` (0–365), `includePrivate`, `demo`, `overwrite`, `onProgress` | `InitResult` | `CQ_ALREADY_INITIALIZED`, `CQ_DATA_CORRUPT` (damaged save without `overwrite`), `CQ_AUTH_MISSING` (unless `demo`), `CQ_SCOPE_MISSING` (`includePrivate` without the `repo` scope) |
| `sync` | `mode`, `backfillDays`, `includePrivate`, `force`, `onProgress` | `SyncResult` | `CQ_NOT_INITIALIZED`, `CQ_DATA_CORRUPT`, `CQ_AUTH_MISSING`, `CQ_SCOPE_MISSING`, `CQ_STATE_CONFLICT` (demo character without `force`), and in the real engine `CQ_RATE_LIMIT`, `CQ_NETWORK`, `CQ_GITHUB_ERROR`, `CQ_AUTH_INVALID`, `CQ_CANCELLED` |
| `getDashboard`, `getProfile`, `getStats`, `getStatus`, `listQuests`, `listInventory`, `listAchievements`, `listBattles`, `exportData` | see typedefs | `DashboardDTO`, `CharacterDTO`, `StatsDTO`, `StatusDTO`, `QuestDTO[]`, `InventoryDTO`, `AchievementDTO[]`, `BattleSummaryDTO[]`, `ExportResult` | `CQ_NOT_INITIALIZED`, `CQ_DATA_CORRUPT` |
| `getQuest`, `getItem`, `getAchievement`, `getBattle` | an id | the DTO | as above, plus `CQ_NOT_FOUND` |
| `claimQuest` | `questId`, `periodKey`, `dryRun` | `QuestDTO` | `CQ_NOT_FOUND`, `CQ_STATE_CONFLICT` (already claimed, or not complete) |
| `equipItem` | `itemId`, `slot` | `InventoryDTO` | `CQ_NOT_FOUND` (not owned), `CQ_USAGE` (wrong slot) |
| `unequipItem` | `slot` | `InventoryDTO` | `CQ_USAGE` |
| `auth.status` | none | `AuthStatusDTO` | none; works in every state |
| `auth.login` | `token`, `useKeychain` | `AuthStatusDTO` | `CQ_AUTH_INVALID` |
| `auth.logout` | none | `AuthStatusDTO` | none |
| `getConfig` | none | `ConfigDTO` | none; works in every state |
| `updateConfig` | a partial `ConfigDTO` | `ConfigDTO` | `CQ_USAGE` for unknown keys, bad values, `schemaVersion`, or a daily commit soft cap above the hard cap |
| `doctor` | none | `DoctorReport` | none; works in every state, with `ok: false` when the save is damaged |

## Behaviour worth knowing

- **Sync is idempotent.** A second sync of the same events adds nothing and awards 0 XP. `full` mode re-reads everything and still awards nothing twice.
- **Sync modes.** `incremental` reads events only. `backfill` also reads the contribution window and sets `coverage.backfillDays` and `backfillThrough`. `full` does a backfill and records `coverage.lastFullSyncAt`.
- **`includePrivate`** (on `init` and `sync`) needs the `repo` scope. On `sync` it opts in or out for this and later syncs; leaving it out changes nothing.
- **Demo characters.** `init({ demo: true })` works offline and sets `coverage.demo`. `sync` throws `CQ_STATE_CONFLICT` until `force: true`, which replaces the demo character with a new one for the signed-in user.
- **`claimQuest({ dryRun: true })`** returns the quest as it would look after claiming (`status: 'claimed'`, `claimedAt` set) and writes nothing. A real claim is exactly once; a second claim is `CQ_STATE_CONFLICT` and awards nothing.
- **`equipItem`** swaps an occupied slot in one step. **`unequipItem`** on an empty slot is a no-op that returns the current inventory.
- **`init({ method: 'prompt' })`** behaves like the default: the engine can't prompt, the CLI does and passes the token to `auth.login`.
- **`getStats({ explain })`** has no effect: `StatsDTO` always carries each stat's formula and inputs.
- **Tokens never appear in any DTO.**
