# Contract requests (Person B → Person A)

The CLI talks to one interface: `Core` in `src/core-contract.js` (UX spec §4).
Today `src/core.js` always returns the deterministic mock (`src/core-mock.js`).
When the engine lands, `src/core.js` will wrap `createEngine()` in an adapter
(`src/core-adapter.js`, Person B, **not written yet**: it's blocked on the
engine). The adapter consumes the Engine API as specified in
`docs/architecture/MODULE_CONTRACTS.md` §3 and `DATA_MODELS.md` §5 without
changing it.

- §1 maps each `Core` call to the Engine and lists the derivations the adapter must do.
- §3 lists the gaps where the documented Engine API can't supply what a screen shows. Each one is a minimal proposal.
- §4 lists architecture decisions that need ADR-000 sign-off from both developers.

## 1. Method mapping (verified against MODULE_CONTRACTS §3 and DATA_MODELS §5)

| `Core` (UI-facing) | Engine call | Adapter derivation / gap |
|---|---|---|
| `auth.status()` | `auth.status()` → `AuthStatusDTO` | `login` ← `username` |
| `auth.login(cb)` | `auth.login(LoginInput)` | `LoginInput` is `{ token?, useKeychain? }` (env/keychain/`gh`, ADR-006); there's **no device-code flow**. See **R1** |
| `auth.logout()` | `auth.logout()` | none |
| `sync.run({ user, onStep, onProgress })` | `sync({ onProgress })`; `init(...)` when `CQ_NOT_INITIALIZED` | `SyncInput` has **no username** (it lives in config / `InitInput.username`), so `sync --user` has no engine equivalent. `SyncProgress.phase` is `auth\|fetch-events\|fetch-contributions\|normalize\|award\|battles\|save\|done` with `counts { events, days, newActivities }`, not the UI's six steps. `SyncResult` has no commit/PR/review/issue counts. See **R2** |
| `character.get()` | `getProfile()` → `CharacterDTO` | Not a rename; derived: `name` ← `username`, `class` ← `className`, `xp` / `xpToNext` ← `xp.intoLevel` / `xp.span` (semantics to confirm with A), `stats.*` ← `stats.*.effective`, `streakDays` ← `streak.currentDays`, `buffs[].xpBonusPct` ← the XP-multiplier entry of `BuffDTO.effects` (effect `type` names aren't specified yet, see **R3**), `equipped` ← `EquippedDTO` (`slot`, `itemId`, `name`, `rarity`; `description` needs `getItem` or `listInventory`) |
| `activity.recent({ limit })` | `getDashboard().recentActivity` → `ActivitySummaryDTO[]` (**up to 5**) | `type` ← `kind`, `repo` ← `repository`, `at` ← `occurredAt`, `xp` ← `xpAwarded` (already provided). Missing: a ref such as `#128`, the reward `effect`, and any way to get more than 5 (`watch` asks for 20). See **R4** |
| `activity.subscribe(fn)` | none | Optional in `Core`; `watch --live` degrades to replay. See **R8** |
| `battles.pending()` | none | `BattleListInput` is `{ limit, outcome }`: there's **no pending state**. Battles resolve during `sync` (`SyncResult.battles`). See **R5** |
| `battles.fight(id)` | `getBattle(id)` → `BattleDTO` | `rounds` already exist: `actor` ← `attacker` (`player` → `hero`), `action` ← `text`, `damage`, `crit`, `bossHpAfter` ← `monsterHp`. `victory` ← `outcome === 'win'`, `xpGained` ← `rewards.xp`, `itemUnlocked` ← `getItem(rewards.itemId)`, boss `name` / `maxHp` ← `monster`, `triggerRef` ← `pullRequest.repository#number`. Missing: level-up and stat gains. See **R5** |
| `inventory.list()` | `listInventory()` → `InventoryDTO` | `equipped` ← non-null values of `equipped: Record<Slot, ItemDTO\|null>`; `bag` ← `items.filter(i => !i.equippedIn).map(i => i.item)`. `quantity` / `capacity` aren't shown yet |
| `inventory.equip(id)` | `equipItem({ itemId })` | none (the engine swaps occupied slots atomically) |
| `inventory.unequip(id)` | `unequipItem({ slot })` | adapter looks up the item's slot |
| `quests.list({ status })` | `listQuests({ status })` → `QuestDTO[]` | UI `done` ← engine `completed` + `claimed`; `progress` / `target` ← `progress.current` / `.target`; `rewardXp` ← `reward.xp`; `rewardItem` ← `getItem(reward.itemId)`. `claimable` / `claimQuest` have no UI (the spec has no `quests claim`, see **D4**) |
| `achievements.list()` | `listAchievements()` → `AchievementDTO[]` | `unlockedAt`, `progress.current` / `.target` map directly; "locked" ← `!unlocked && hidden`. See **R6** |
| `config.get/set('animation')` | `getConfig` / `updateConfig({ display: { animation } })` | nested key |
| `config.get/set('color')` | `display.color` | `true` ↔ `'auto'`, `false` ↔ `'never'` |
| `config.get/set('ascii')` | `display.unicode` | `true` ↔ `'never'`, `false` ↔ `'auto'` |
| `config.get/set('onboarded')` | none | Not in `ConfigDTO`, and unknown keys are rejected (`CQ_USAGE`). See **R7** |

## 2. Error and exit-code mapping

| Engine code | `CoreError.code` | CLI exit (UX spec) | Engine `EXIT_CODES` (MODULE_CONTRACTS §4 / PRD §13) |
|---|---|---|---|
| `CQ_AUTH_MISSING`, `CQ_AUTH_INVALID`, `CQ_SCOPE_MISSING` | `AUTH_REQUIRED` | 2 | 3 |
| `CQ_RATE_LIMIT` | `RATE_LIMITED` (`retryAfter` from `details.resetAt`) | 3 | 4 |
| `CQ_NETWORK`, `CQ_GITHUB_ERROR` | `NETWORK` | 4 | 4 |
| `CQ_NOT_FOUND` | `NOT_FOUND` | 5 | 1 |
| `CQ_NOT_INITIALIZED` | `INVALID_STATE` (hint must say `commitquest init`) | 6 | 5 |
| `CQ_DATA_CORRUPT`, `CQ_SCHEMA_MIGRATION` | `INVALID_STATE` | 6 | 6 |
| `CQ_STATE_CONFLICT`, `CQ_LOCKED` | `INVALID_STATE` | 6 | 1 |
| `CQ_USAGE` (CLI-side) | none | 1 | 2 |
| `CQ_CANCELLED` | none | 130 | 130 |
| anything else | `UNKNOWN` | 1 | 1 |

**`--json` error codes.** `error` is the shared `ErrorDTO` (`{ code, message, hint?, details?, exitCode }`) with a `CQ_*` code. The adapter passes the engine's exact code through (`CoreError` option `engineCode`). Without one, the CLI maps `AUTH_REQUIRED` → `CQ_AUTH_MISSING`, `RATE_LIMITED` → `CQ_RATE_LIMIT` (with `details.retryAfter`), `NETWORK` → `CQ_NETWORK`, `NOT_FOUND` → `CQ_NOT_FOUND`, `INVALID_STATE` → `CQ_STATE_CONFLICT`, usage → `CQ_USAGE`, and anything else → `CQ_UNKNOWN` (`src/ui/errors.js`).

**The two exit-code tables conflict, and this is unresolved (D1).** The process exit
codes follow the UX spec (`src/ui/errors.js`). The shared contract and its
tests still use PRD §13 (`src/shared/errors.js`, `test/unit/shared-errors.test.js`).
ADR-000 says exit codes are a shared contract that needs an ADR and sign-off from both developers.

## 3. Requests to Person A

**R1. Interactive sign-in.** Onboarding shows a device code and URL while it
waits. The Engine supports only token sources (env, keychain, `gh`).
Either add `LoginInput.onDeviceCode?: ({ userCode, verificationUri, expiresIn }) => void`
with an OAuth device flow, or agree that the UI shows "set `GITHUB_TOKEN` or run
`gh auth login`" instead. The latter changes the spec's onboarding screen.

**R2. Sync progress and counts.** Either `SyncProgress` gains
`step: 'auth'|'commits'|'prs'|'reviews'|'issues'|'calc'` with a per-step
`detail`, or the UI's six steps are remapped onto the engine phases (a spec
change). The summary needs per-kind counts: `SyncResult.newActivitiesByKind?:
Record<ActivityKind, number>`. Decide whether `sync --user` is dropped or maps
to `updateConfig({ username })`.

**R3. Buff effect vocabulary.** Specify the `BuffDTO.effects[].type` that
means "XP multiplier" and the unit of `value`, so `xpBonusPct` is derived
reliably.

**R4. Activity list.** `ActivitySummaryDTO` gains `ref?: string` (for example
`#128`) and `effect?: 'boss'|'quest'|'xp_multiplier'`. Add `listActivity({ limit })`,
or raise the dashboard cap, so `watch` can show more than 5 events.

**R5. Battles.** The `battle` command needs to know which resolved battles the
player hasn't watched yet. Either add `listBattles({ unseen: true })` plus
`markBattleSeen(id)`, or agree that `battle` replays the latest battle
(`listBattles({ limit: 1 })`). `BattleDTO` (or `rewards`) also needs
`levelUp?: { from, to, statGains }` for the level-up screen.

**R6. Locked achievement hints.** For `hidden` achievements, confirm whether
`description` is safe to show as the hint or add `hint?: string`.

**R7. Onboarding state.** Either add `ConfigDTO.ui: { onboarded?: boolean, onboardingStep?: string }`,
or let the UI treat "`getProfile` doesn't throw `CQ_NOT_INITIALIZED`" as
onboarded. That needs no engine change but loses resume-at-step.

**R8 (optional). Live activity.** `subscribe?(fn) => unsubscribe`, backed
by the events ETag poll.

## 4. Decisions needing ADR-000 sign-off (both developers)

| # | Decision | Conflicts with | Status |
|---|---|---|---|
| D1 | CLI exit codes follow the UX spec. Until settled, a `--json` `ErrorDTO` pairs a shared `CQ_*` code with the UX exit number (for example `CQ_AUTH_MISSING` with `exitCode: 2`, where `EXIT_CODES` says 3) | PRD §13, FR-ERR-1, MODULE_CONTRACTS §4 | **open** |
| D2 | UI consumes a B-owned `Core` interface through an adapter instead of calling the Engine directly | MODULE_CONTRACTS §5 (CLI ↔ Engine mapping), §7 (`COMMITQUEST_ENGINE=fake`), §8 (render-model seam), §11 seam DoD | **open** |
| D3 | Custom ANSI renderer on `node:readline` (no Ink, `@clack/prompts`, or `src/ui/render-model.js`) | ADR-003 (accepted: hybrid Ink + pure renderers + clack) | **open**: needs a superseding ADR |
| D4 | Command and flag surface from the UX spec: adds `watch`, `demo`, `login`, `logout`, `--ascii`, `--debug`; drops `stats`, `status`, `doctor`, `export`, `quests claim`, `inventory inspect/equip/unequip` subcommands, `auth status`, `--plain`, `--yes`, `--verbose` | MODULE_CONTRACTS §5, PRD command list | **open** |
| D5 | `--json` `data` uses the UI `Core` shapes (for example `profile` is a flat character with numeric stats, `inventory` is `{ equipped, bag }`, `config` is `{ animation, color, ascii, onboarded }`), not the Engine DTOs (`CharacterDTO`, `InventoryDTO`, `ConfigDTO`). Once the adapter exists, the alternative is to emit the Engine DTOs directly. | MODULE_CONTRACTS §5 (`--json` returns the DTO) | **open** |

## 5. Not consumed by the UI (yet)

`getStats`, `getStatus`, `getQuest`, `getItem` (needed only by the adapter),
`getAchievement`, `claimQuest`, `doctor`, `exportData`.
