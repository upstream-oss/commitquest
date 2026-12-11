# CommitQuest — Data Models

> Phase 4 deliverable. Defines content formats, the event-sourced journal, the state snapshot, domain DTOs, derivation rules, idempotency, migrations, and coverage/backfill semantics.
> **This file is a contract.** Changing a field or enum requires an ADR and sign-off from both developers.

---

## 1. Conventions

- **Content JSON** (`data/**`) keeps the repo's existing **snake_case** field names for contributor familiarity.
- **Internal DTOs** (engine ↔ CLI) use **camelCase**.
- **Timestamps** in persisted data and DTOs are **ISO-8601 UTC** (`2026-12-05T09:31:04.000Z`).
- **Local dates** are `YYYY-MM-DD` strings derived with an explicit IANA timezone (ADR-010).
- **IDs**
  - Content IDs: kebab-case slug, `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
  - Journal IDs are namespaced strings: `act:*`, `award:*`, `battle:*`, `ach:*`, `quest:*`, `item:*`, `buff:*`, `adj:*`.
  - Every journal entry has a monotonic integer `seq` and a stable namespaced `id`.
- **Money-like numbers** (XP) are integers; multipliers are floats rounded with `Math.round` at award time and stored.
- **No `undefined` in persisted JSON**; use `null`.

---

## 2. Content models (`data/**`, snake_case)

Each file is one entity. Optional `id` is recommended; if omitted, the loader derives `id` from the filename slug. IDs must be unique per entity type.

### 2.1 Monster (existing; additive)

```json
{
  "$schema": "../../schemas/monster.schema.json",
  "id": "null-pointer-phantom",
  "name": "Null Pointer Phantom",
  "description": "A wraith born from an unhandled exception.",
  "difficulty": "easy",
  "hp": 50,
  "attack": 10,
  "xp_reward": 50,
  "drop_chance": 0.3,
  "item_reward": "debugger-lens",
  "stat_bonus": { "int": 1 },
  "tags": ["bug", "beginner"],
  "version": "1.0.0"
}
```

**Additive fields**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | recommended | Derived from filename if absent; enforced unique |
| `tier` | `easy\|medium\|hard\|boss` | optional | Defaults from `difficulty`; drives rewards |
| `defense` | integer ≥ 0 | optional | Default 0 |
| `drop.item_id` | string | optional | Preferred over legacy `item_reward` |
| `drop.chance` | number 0..1 | optional | Preferred over legacy `drop_chance` |
| `flavor` | string | optional | Display text |

Legacy fields remain supported: `xp_reward`, `drop_chance`, `item_reward`, `stat_bonus`, `file_patterns`, `primary_stat`.

### 2.2 Item (existing; additive)

```json
{
  "$schema": "../../schemas/item.schema.json",
  "id": "coffee-of-infinite-focus",
  "name": "Coffee of Infinite Focus",
  "description": "One more commit. Just one.",
  "rarity": "rare",
  "slot": "weapon",
  "stat_bonus": { "dex": 5 },
  "effects": [
    { "type": "flat", "stat": "dex", "value": 5 },
    { "type": "streak_bonus", "value": 0.1 }
  ],
  "effect": "Reduces distraction; +5 DEX.",
  "unique": true,
  "version": "1.0.0"
}
```

**Additive fields**

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | recommended | Derived from filename if absent |
| `slot` | `weapon\|offhand\|head\|body\|trinket\|none` | optional | Default `none` (non-equippable legacy items) |
| `effects` | Effect[] | optional | Structured modifiers; engine sums with `stat_bonus` |
| `unique` | boolean | optional | Only one copy may be owned |
| `flavor` | string | optional | |

**Effect object**

```json
{ "type": "flat" | "percent" | "streak_bonus" | "xp_bonus" | "crit_bonus",
  "stat": "str" | "int" | "dex" | "con" | null,
  "value": 0.0 }
```

Legacy `effect` (string) is flavor only; it never affects math. `stat_bonus` is still applied.

**Legacy slot migration map** (applied by content migration, not at runtime):

| Item | slot |
|---|---|
| coffee-of-infinite-focus | weapon |
| debugger-lens | offhand |
| ci-shield | offhand |
| rubber-duck-of-wisdom | trinket |

### 2.3 Class (existing; additive)

```json
{
  "$schema": "../../schemas/class.schema.json",
  "id": "frontend-knight",
  "name": "Frontend Knight",
  "description": "Sworn protector of the user experience.",
  "primary_stat": "dex",
  "stat_bonus": { "dex": 3 },
  "file_patterns": { "css": 0.9, "scss": 0.9, "jsx": 0.8, "tsx": 0.8, "vue": 0.8 },
  "passive": "Gain 5% bonus XP on UI-related commits.",
  "version": "1.0.0"
}
```

Class detection = weighted count of touched file extensions over the detection window. Highest score wins; ties → class order; no evidence → **Full Stack Ranger** fallback class (`id: full-stack-ranger`).

### 2.4 Achievement (existing; additive)

```json
{
  "$schema": "../../schemas/achievement.schema.json",
  "id": "first-blood",
  "name": "First Blood",
  "description": "Push your first commit.",
  "trigger": { "event": "commit", "count": 1 },
  "xp_reward": 50,
  "item_reward": null,
  "hidden": false,
  "version": "1.0.0"
}
```

The legacy `trigger` is a loose object. **Canonical form:** `{ "metric": Metric, "target": integer, "filters": {} }`. The loader accepts the legacy `{ "event", "count" }` shape and normalizes it (`event` → `metric`, `count` → `target`).

### 2.5 Quest (new)

```json
{
  "$schema": "../../schemas/quest.schema.json",
  "id": "daily-review-one",
  "title": "Review a pull request",
  "description": "A second pair of eyes saves a deploy.",
  "type": "daily",
  "repeat": "daily",
  "objectives": [
    { "metric": "reviews_given", "target": 1, "filters": { "repo": "*" } }
  ],
  "reward": { "xp": 25, "item_id": null },
  "hidden": false,
  "prerequisites": [],
  "version": "1.0.0"
}
```

| Field | Rule |
|---|---|
| `type` | `daily\|weekly\|story\|milestone`; must match `repeat` for daily/weekly |
| `repeat` | `daily` (period key = local date), `weekly` (ISO week), `once` (story/milestone) |
| `objectives` | 1..5; all must complete |
| `objectives[].metric` | See Metric enum |
| `objectives[].filters` | optional; `repo`, `language`, `tier` |
| `reward.xp` | integer ≥ 0 |
| `reward.item_id` | existing item or `null` |
| `prerequisites` | quest IDs; must be acyclic |

**Metric enum:** `commits`, `prs_opened`, `prs_merged`, `reviews_given`, `issues_opened`, `issues_closed`, `repos_contributed`, `streak_days`, `xp_earned`, `battles_won`, `monsters_defeated`, `items_collected`.

### 2.6 Content manifest (new, optional)

`data/content.json` optional index via `{ "monsters": [...], "items": [...] }` is **not required**; the loader reads directories. Avoid duplicate sources of truth.

---

## 3. Journal — event-sourced append-only log

**Location:** `${dataDir}/journal-YYYY-MM.jsonl` (monthly rotation; one JSON object per line).

**Why event sourcing:** every state change is an immutable, auditable row; the snapshot is a fold; crash recovery = replay tail; idempotency = unique entry IDs.

### 3.1 Entry envelope

```json
{
  "seq": 1285,
  "id": "award:act:rest:392817:commit",
  "type": "xp_award",
  "at": "2026-12-05T09:31:04.000Z",
  "schemaVersion": 1,
  "payload": {}
}
```

- `seq`: globally monotonic, assigned at append time; persisted in snapshot as `lastSeq`.
- `id`: unique across all types; used for dedupe.
- `type`: one of the entry types below.
- `payload`: type-specific.

### 3.2 Entry types

| `type` | Purpose | Unique key (`id`) |
|---|---|---|
| `activity` | Normalized GitHub fact | `act:<source>:<stableEventId>` |
| `xp_award` | XP granted | `award:<activityId or source>:<kind>` |
| `battle` | Resolved battle record | `battle:<prNodeId>` |
| `achievement_unlock` | Achievement unlocked | `ach:<achievementId>` |
| `item_grant` | Item added | `item:<grantId>` |
| `item_equip` / `item_unequip` | Equipment change | `equip:<seq>` (state-changing, not deduped) |
| `quest_claim` | Quest reward claimed | `quest:<questId>:<periodKey>` |
| `buff_grant` / `buff_expire` | Buff lifecycle | `buff:<buffId>:<periodKey>` |
| `adjustment` | Manual/repair XP change (audited) | `adj:<uuid>` |
| `snapshot` | Optional marker linking snapshot | `snap:<seq>` |

Award entry types (within `xp_award.payload.entryType`): `activity`, `achievement`, `quest`, `battle`, `backfill`, `adjustment`.

### 3.3 Activity payload

```json
{
  "source": "rest-events",
  "kind": "pr_merged",
  "occurredAt": "2026-12-04T18:22:11.000Z",
  "localDate": "2026-12-04",
  "timezone": "Asia/Kolkata",
  "repository": { "nameWithOwner": "acme/web", "private": false, "language": "TypeScript" },
  "actor": "parthdagia05",
  "attribution": "authored",
  "units": 1,
  "details": {
    "prNumber": 482,
    "prNodeId": "PR_kwDO...",
    "title": "Refactor auth pipeline",
    "linesAdded": 312,
    "linesRemoved": 88,
    "filesChanged": 12,
    "languages": ["ts", "tsx", "css"],
    "merged": true,
    "reviewCount": 2
  },
  "coverage": "event"
}
```

**Activity kinds**

| kind | Source | Notes |
|---|---|---|
| `commit` | REST PushEvent / GraphQL summary | `units` = commit count (push size) |
| `pr_opened` | REST PullRequestEvent | |
| `pr_merged` | REST PullRequestEvent (closed+merged) | Drives battles |
| `pr_reviewed` | REST PullRequestReviewEvent | |
| `issue_opened` | REST IssuesEvent | |
| `issue_closed` | REST IssuesEvent | |
| `backfill_day` | GraphQL contribution calendar | Aggregate daily total (`units` = contributionCount) |
| `backfill_summary` | GraphQL totals | Aggregate per kind for the window |
| `manual` | `commitquest add` (optional v1.1) | Explicit user-entered activity |

**Attribution:** `authored`, `reviewed`, `coauthored`, `assigned`, `commented` (only `authored`/`reviewed` count for XP in v1; commented may count for quests later).

**Coverage:** `event` (full detail, last ~30 days via REST), `aggregate` (counts only), `manual`.

### 3.4 XP award payload

```json
{
  "entryType": "activity",
  "activityId": "act:rest-events:392817",
  "kind": "pr_merged",
  "baseXp": 50,
  "multiplier": 1.45,
  "awardedXp": 73,
  "occurredAt": "2026-12-04T18:22:11.000Z",
  "seasonId": "2026-autumn",
  "meta": { "streakDays": 9, "source": "rest-events", "battleId": "battle:PR_kwDO...", "rulesVersion": 1 }
}
```

**Invariant:** `awardedXp = Math.round(baseXp * multiplier)` and `multiplier` is computed **at the activity's local date** from the streak as of that date. Awards are immutable; replay never re-derives them.

### 3.5 Battle payload (see §6.3)

### 3.6 Journal write protocol

1. Acquire lock.
2. Append new entries (`activity` before `xp_award`/`battle`).
3. `fsync`/flush the file.
4. Fold new entries into in-memory state.
5. Write `state.json` atomically (temp → rename), keep `state.json.bak`, set `lastSeq`.
6. Release lock.

Crash between 2 and 5 → replay tail on next start. Crash between 3 and 5 with partial snapshot → ignore, replay. Partial last line in journal → truncate to last valid newline and log; never guess.

---

## 4. State snapshot (`state.json`)

Materialized fold; always rebuildable from the journal. Written atomically.

```json
{
  "schemaVersion": 1,
  "meta": {
    "createdAt": "2026-12-01T10:00:00.000Z",
    "updatedAt": "2026-12-05T09:31:04.000Z",
    "lastSyncAt": "2026-12-05T09:31:04.000Z",
    "lastSeq": 1285,
    "appVersion": "0.1.0",
    "combatRulesVersion": 1,
    "contentFingerprint": "sha256:...",
    "timezone": "Asia/Kolkata"
  },
  "character": {
    "username": "parthdagia05",
    "classId": "frontend-knight",
    "classProvisional": false,
    "classDetectedAt": "2026-12-01T10:05:00.000Z",
    "classHistory": [ { "classId": "frontend-knight", "from": "2026-12-01T10:05:00.000Z" } ],
    "seasonId": "2026-autumn",
    "createdAt": "2026-12-01T10:00:00.000Z"
  },
  "xp": {
    "total": 2516,
    "currentLevel": 9,
    "currentLevelXp": 2263,
    "nextLevelXp": 2700
  },
  "streak": {
    "currentDays": 9,
    "longestDays": 21,
    "lastActiveDate": "2026-12-05",
    "multiplier": 1.45,
    "activeToday": true
  },
  "inventory": {
    "items": [
      { "itemId": "coffee-of-infinite-focus", "quantity": 1, "acquiredAt": "2026-12-02T...", "source": "battle:battle:PR_kwDO..." }
    ],
    "equipped": { "weapon": "coffee-of-infinite-focus", "offhand": "debugger-lens", "head": null, "body": null, "trinket": null }
  },
  "achievements": {
    "unlocked": [ { "id": "first-blood", "unlockedAt": "2026-12-01T10:05:00.000Z" } ]
  },
  "quests": {
    "claims": [ { "questId": "daily-review-one", "periodKey": "2026-12-05", "claimedAt": "..." } ],
    "story": { "fix-flaky-ci": { "status": "active", "progress": 0 } }
  },
  "buffs": [
    { "id": "focused", "name": "Focused", "source": "streak", "grantedAt": "...", "expiresAt": "...", "effects": [ { "type": "label" } ] }
  ],
  "battles": { "recent": [ /* up to 200 battle payloads */ ], "counters": { "won": 37, "lost": 2 } },
  "coverage": {
    "eventWindowDays": 30,
    "backfillDays": 90,
    "earliestEventAt": "2026-11-05T...",
    "backfillThrough": "2026-09-06",
    "privateIncluded": false,
    "lastFullSyncAt": "..."
  },
  "derivedFingerprint": "journal:1285",
  "counters": { "activityEvents": 1284, "xpAwards": 1190 }
}
```

**Rules**

- `xp`, `streak`, `derivedFingerprint`, and `counters` are derived; store for speed but validate/recompute when `derivedFingerprint !== journal:lastSeq`.
- `battles.recent` is capped at 200 (older battles remain in the journal).
- Inventory stores `itemId` references, not item definitions.
- `equipped` maps slot → `itemId|null`; must reference an owned item; validated on load.
- `quests.claims` prevents double-claiming; keyed by `questId + periodKey`.
- Content edits do **not** retroactively change awards; they change future rewards/derived display only. `contentFingerprint` is tracked.

---

## 5. Domain DTOs (engine → CLI, camelCase)

JSDoc typedefs live in `src/shared/contracts.js`. This is the human summary.

### 5.1 CharacterDTO

```ts
{
  username: string,
  className: string,
  classId: string,
  classProvisional: boolean,
  level: number,
  xp: { total, currentLevelXp, nextLevelXp, intoLevel, span, percent },
  stats: {
    str: { base, bonus, effective },
    int: { base, bonus, effective },
    dex: { base, bonus, effective },
    con: { base, bonus, effective }
  },
  streak: { currentDays, longestDays, multiplier, lastActiveDate, timezone, activeToday, label },
  buffs: BuffDTO[],
  equipped: EquippedDTO[],
  achievements: { unlocked: number, total: number, recent: AchievementDTO[] },
  season: { id, start, end },
  coverage: CoverageDTO,
  updatedAt: string
}
```

### 5.2 DashboardDTO

```ts
{
  character: CharacterDTO,
  recentActivity: ActivitySummaryDTO[],   // up to 5
  lastBattle: BattleSummaryDTO | null,
  quests: { daily: QuestDTO[], weekly: QuestDTO[] },
  sync: { lastSyncAt: string|null, stale: boolean, staleAfterMinutes: number },
  hints: string[]
}
```

### 5.3 QuestDTO

```ts
{
  id, title, description, type, status: 'active'|'completed'|'claimed'|'locked',
  progress: { current, target, percent },
  objectives: { metric, current, target }[],
  reward: { xp, itemId: string|null },
  periodKey: string,
  expiresAt: string|null,
  claimable: boolean,
  claimedAt: string|null
}
```

### 5.4 InventoryDTO

```ts
{
  items: { item: ItemDTO, quantity, acquiredAt, equippedIn: Slot|null, source }[],
  equipped: Record<Slot, ItemDTO|null>,
  slots: Slot[],          // weapon, offhand, head, body, trinket
  capacity: number,
  used: number
}
```

### 5.5 ItemDTO

```ts
{ id, name, description, rarity, slot, statBonus, effects, flavor, unique }
```

### 5.6 BattleDTO

```ts
{
  id, occurredAt,
  pullRequest: { number, title, repository, nodeId, linesAdded, linesRemoved, filesChanged, languages },
  challenge: { score, tier, factors: { size, files, reviews, languageDiversity } },
  monster: { id, name, tier, maxHp },
  player: { maxHp, attack, defense, critChance },
  rounds: { n, attacker: 'player'|'monster', damage, crit, playerHp, monsterHp, text }[],
  outcome: 'win'|'loss',
  rewards: { xp, itemId: string|null, achievementIds: string[] },
  seed: number,
  rulesVersion: number
}
```

### 5.7 StatsDTO

```ts
{
  stats: { key: 'str'|'int'|'dex'|'con', label, value, base, bonus,
           formula, inputs: Record<string, number>, descriptor }[],
  totals: { commits, prsOpened, prsMerged, reviews, issuesClosed, repos, xp, battlesWon },
  window: { from, to }
}
```

### 5.8 DoctorReport

```ts
{
  ok: boolean,
  checks: { id, status: 'pass'|'warn'|'fail', message, hint? }[],
  environment: { node, os, terminal, color, unicode, tty },
  auth: { method: 'env'|'keychain'|'gh'|'none', username?, scopes?: string[] },
  rateLimit: { limit, remaining, resetAt, resource },
  storage: { dataDir, configDir, writable, journalBytes, lastSeq },
  coverage: CoverageDTO
}
```

### 5.9 ErrorDTO

```ts
{ code: ErrorCode, message: string, hint?: string, details?: object, exitCode: number }
```

### 5.10 Supporting DTOs

```ts
CoverageDTO = {
  mode: 'event' | 'aggregate',
  eventWindowDays: number,          // 30
  backfillDays: number,             // 0..365
  earliestEventAt: string | null,
  backfillThrough: string | null,   // local date
  privateIncluded: boolean,
  lastFullSyncAt: string | null,
  labels: { events: 'event', backfill: 'aggregate' }
}

BuffDTO = {
  id, name, description, source: 'streak'|'item'|'quest'|'system',
  grantedAt, expiresAt: string | null,
  effects: { type, stat?: StatKey|null, value? }[],
  labelOnly: boolean
}

EquippedDTO = { slot: Slot, itemId: string, name: string, rarity: Rarity }

ActivitySummaryDTO = {
  id, kind: ActivityKind, repository: string, title: string,
  occurredAt, localDate, xpAwarded: number, coverage: 'event'|'aggregate'
}

AchievementDTO = {
  id, name, description, hidden: boolean,
  unlocked: boolean, unlockedAt: string | null,
  progress: { current: number, target: number },
  reward: { xp: number, itemId: string | null }
}

BattleSummaryDTO = {
  id, occurredAt, monsterName, tier: 'easy'|'medium'|'hard'|'boss',
  outcome: 'win'|'loss', pullRequestTitle, repository, xpEarned, itemId: string | null
}

StatusDTO = {
  period: { from, to, label: 'week'|'month'|'season'|'all' },
  totals: { commits, prsOpened, prsMerged, reviews, issuesOpened, issuesClosed,
            repos, xpEarned, battlesWon, battlesLost, questsCompleted },
  deltas: Record<string, number> | null,
  streak: CharacterDTO['streak'],
  level: number,
  coverage: CoverageDTO,
  generatedAt: string
}

AuthStatusDTO = {
  authenticated: boolean,
  method: 'env'|'keychain'|'gh'|'none',
  username: string | null,
  scopes: string[],
  rateLimit: { limit, remaining, resetAt: string|null, resource: string } | null
}

type Slot = 'weapon' | 'offhand' | 'head' | 'body' | 'trinket'
type Rarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary'
type StatKey = 'str' | 'int' | 'dex' | 'con'
```

---

## 6. Domain rules encoded by the models

### 6.1 Level curve

`totalXpForLevel(L) = Math.round(100 * Math.pow(L - 1, 1.5))` → cumulative XP needed to reach level `L` (`L1 = 0`).
Verified: L2 = 100, L3 = 283, L4 = 520, L5 = 800, L10 = 2,700, L11 = 3,162, L12 = 3,637.
`levelFromXp(total)` finds the largest `L` with `totalXpForLevel(L) <= total`, capped at **99** (XP keeps accumulating; level stays 99).
`xp.currentLevelXp` is the **level start threshold** (not total); `intoLevel = total - currentLevelXp`.

> Resolution note: an earlier draft used `100 * L^1.5` with a special-cased L1, which made the first level the longest and the first increment non-monotonic. The canonical curve shifts the index so per-level XP increases smoothly; `L3 = 283` is the value previously mislabeled `L2`. The PRD table is authoritative. Always show `xp.total`, `intoLevel`, and `nextLevelXp`.

### 6.2 Stats (bounded, documented formulas)

| Stat | Base formula | Descriptor |
|---|---|---|
| STR | `10 + round(6 * log2(1 + commits30d / 25))` | commit volume |
| INT | `10 + round(6 * log2(1 + reviews30d / 10))` | reviews given |
| DEX | `10 + round(6 * log2(1 + currentStreakDays / 3))` | streak length |
| CON | `10 + round(6 * log2(1 + repos30d / 2))` | repo diversity |

- `base` from formulas above (window = 30 days, configurable), `bonus` from class + equipped items + buffs, `effective = base + bonus`.
- Bounded so stats cannot inflate linearly; explainable via `stats --explain`.

### 6.3 Combat (deterministic)

- Triggered by `pr_merged` activities with full detail (`coverage: event`); aggregate backfill never battles.
- Challenge score from PR size/files/reviews/languages → tier `easy|medium|hard|boss`.
- Player combat values derived from effective stats and level at the merge time (`playerSnapshot`).
- Seed = `hash(prNodeId)` → `mulberry32`.
- Soft cap: battles resolve in chronological order; each merge yields at most one battle.
- Battle record is appended **once** per `prNodeId`; replays use the stored record.

### 6.4 Streak

- A day is "active" if ≥1 qualifying activity (`config.gameplay.streakActivity`: `any` default; `commits` optional).
- `currentDays` increments for consecutive local dates; a missed day resets to 0/1.
- `multiplier = clamp(1 + 0.05 * currentDays, 1, 2.0)`; **awarded at the activity's local date**, stored in the award. Day 1 = 1.05, day 20+ = 2.0.
- "Focused" is a **label** displayed while `currentDays ≥ 7` (see `config.gameplay.focusedAt`); it does **not** add a second bonus. (Fixes the double-bonus bug.)
- Backfilled days can reconstruct a historical streak from `backfill_day` counts; labels it `estimated`.

### 6.5 Class

- Weights from touched file extensions over the class detection window (default 90 days, event coverage only).
- Sum weights per class from `file_patterns`; highest wins; ties → content order; no data → `full-stack-ranger`.
- Class changes are recorded in `classHistory`; the active class is the latest.
- Aggregate backfill cannot reliably infer extensions → class from aggregates is `provisional` and marked in the DTO.

### 6.6 Achievements / quests / items / buffs

- Achievements evaluate once per activity batch; unlock id prevents duplicates; reward XP goes to the ledger as `entryType: achievement`.
- Quests progress from derived counters for the period; claiming writes `quest_claim` + `xp_award(entryType: quest)` idempotently.
- Item grants are idempotent per `grantId`; `unique` items cannot be granted twice.
- Equipment changes validate slot ownership; stat bonuses recompute.
- Buffs are time-bound entries; `Focused` is a display label derived from the streak (not a stat buff).

---

## 7. Idempotency & dedupe

| Concern | Mechanism |
|---|---|
| Same REST event seen again | `activity.id = act:rest:<type>:<eventId>`; skip if present |
| REST + GraphQL overlap | Backfill excludes days covered by event-granularity data; never mix sources for the same day |
| Double XP | `xp_award.id` unique; award per activity/kind |
| Double battle | `battle.id = battle:<prNodeId>` |
| Double achievement | `ach:<achievementId>` |
| Double quest claim | `quest:<questId>:<periodKey>` |
| Double item | `item:<grantId>` (deterministic grant id, e.g., `battle:<battleId>`) |
| Concurrent sync | file lock; second process exits `CQ_LOCKED` |
| Content change | never rewrites awards; only future/derived display |

**Dedupe index:** on startup, load all `activity` and award IDs from the journal into a `Set` (bounded by journal size; acceptable for 1 year). For very large journals, add a SQLite/index cache in v1.x.

---

## 8. Migration strategy

- `state.schemaVersion` and `journal[].schemaVersion` start at **1**.
- `src/engine/store/migrations/NNN-name.js` exports `{ from, to, migrate(state) }`; run sequentially before load.
- Before any migration: copy `state.json` → `state.json.bak.<from>`; abort on failure with `CQ_SCHEMA_MIGRATION`.
- Content migrations (adding `id`/`slot`) are a one-time script under `scripts/migrate-content.js`; CI validates the result.
- Backward-compatible additions do **not** bump the schema version; breaking changes do.
- A migration must be deterministic and covered by a fixture test.

---

## 9. Coverage & backfill semantics (critical)

GitHub exposes **event detail for ~30 days** (REST) but **contribution totals for up to 1 year** (GraphQL). We treat them differently and label them.

| Data | Source | Granularity | Used for |
|---|---|---|---|
| Last 30 days | REST events | Per event, with PR/file details | XP, battles, class, quests, streaks |
| Days 31–90 (default) | GraphQL contribution calendar | Per day, total count | Streak estimate, capped "legacy" XP, totals |
| Window totals | GraphQL `contributionsCollection` | Per kind (commits/PRs/reviews/issues) and per repo | Achievements/totals, class hint |
| > 1 year | — | — | Not supported |

**Rules**

- `activity.kind = backfill_day`: `units = contributionCount`; `coverage = aggregate`; XP = `min(units, 20) * 1` (small, capped at 20/day) — never battle.
- `activity.kind = backfill_summary`: window totals per kind; XP = capped (`PR merge 20`, `review 3`, `issue 3`). Marked `aggregate` and displayed as "legacy".
- Never claim aggregate data is precise. UI labels: `event` vs `legacy (estimated)`.
- When the 30-day window rolls forward, newly event-covered days replace nothing retrospectively; aggregates remain as historical, labeled.
- **No retroactive re-awarding** when coverage improves; the journal preserves what was awarded.
- First-run: backfill 90 days by default; `--backfill-days` capped at 365; `--no-backfill` for speed.
- Private contributions are excluded unless `--include-private` + token scope; the GraphQL `restrictedContributionsCount` is surfaced but not awarded unless included.

---

## 10. Examples

### 10.1 Journal (three lines)

```jsonl
{"seq":1284,"id":"act:rest-events:392817","type":"activity","at":"2026-12-04T18:25:00.000Z","schemaVersion":1,"payload":{"source":"rest-events","kind":"pr_merged","occurredAt":"2026-12-04T18:22:11.000Z","localDate":"2026-12-04","timezone":"Asia/Kolkata","repository":{"nameWithOwner":"acme/web","private":false,"language":"TypeScript"},"actor":"parthdagia05","attribution":"authored","units":1,"details":{"prNumber":482,"prNodeId":"PR_kwDOabc123","title":"Refactor auth pipeline","linesAdded":312,"linesRemoved":88,"filesChanged":12,"languages":["ts","tsx","css"],"merged":true,"reviewCount":2},"coverage":"event"}}
{"seq":1285,"id":"award:act:rest-events:392817:pr_merged","type":"xp_award","at":"2026-12-04T18:25:00.001Z","schemaVersion":1,"payload":{"entryType":"activity","activityId":"act:rest-events:392817","kind":"pr_merged","baseXp":50,"multiplier":1.45,"awardedXp":73,"occurredAt":"2026-12-04T18:22:11.000Z","seasonId":"2026-autumn","meta":{"streakDays":9,"source":"rest-events","rulesVersion":1}}}
{"seq":1286,"id":"battle:PR_kwDOabc123","type":"battle","at":"2026-12-04T18:25:00.002Z","schemaVersion":1,"payload":{"id":"battle:PR_kwDOabc123","occurredAt":"2026-12-04T18:22:11.000Z","pullRequest":{},"challenge":{},"monster":{},"player":{},"rounds":[],"outcome":"win","rewards":{"xp":0,"itemId":"debugger-lens","achievementIds":[]},"seed":1837462,"rulesVersion":1}}
```

### 10.2 Snapshot fragment

See §4. The snapshot must validate against the Zod state schema on load; on failure, rebuild from journal (and back up the corrupt file).

### 10.3 Awards must be replay-stable

- Fold order: `seq` ascending.
- `xp.total` = sum of `awardedXp` across `xp_award` entries.
- Equipment/quest/achievement/battle state = fold of their entries.
- Never sort by `at`; clock skew is possible; `seq` is authoritative.

---

## 11. Validation

- **Ajv** (draft-07) for content plus semantic checks:
  - unique `id` per type; IDs match the kebab-case regex;
  - `item_reward`/`item_id` reference an existing item;
  - `drop_chance`/`drop.chance` ∈ [0,1];
  - `file_patterns` values > 0;
  - class `primary_stat` ∈ {str,int,dex,con};
  - quest `prerequisites` exist and are acyclic;
  - achievement/quest metrics in the enum.
- **Zod** for config, state, journal payloads (on read), and DTO shape tests.
- `npm test` = content validation + unit + integration (no network).

---

## 12. Storage layout (per OS via `env-paths`)

| Thing | Path |
|---|---|
| Config | `${configDir}/config.json` (e.g., `%APPDATA%\commitquest\Config`) |
| Journal | `${dataDir}/journal-YYYY-MM.jsonl` (e.g., `%LOCALAPPDATA%\commitquest\Data`) |
| Snapshot | `${dataDir}/state.json`, `state.json.bak`, `state.json.bak.*` |
| ETag cache | `${dataDir}/cache/github-etags.json` |
| Lock | `${dataDir}/.lock` |
| Logs | `${dataDir}/logs/commitquest.log` |
| Secret | OS keychain (never on disk by default) |

`COMMITQUEST_DATA_DIR` / `COMMITQUEST_CONFIG_DIR` env overrides enable tests and CI.
