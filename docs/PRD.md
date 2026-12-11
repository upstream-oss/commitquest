# CommitQuest — Product Requirements Document (PRD)

| | |
|---|---|
| **Status** | Draft for build (v1.0) |
| **Owners** | Person A (engine/data), Person B (CLI/UX) |
| **Supersedes** | `README` gameplay claims and `docs/GAME_DESIGN.md` where they conflict |
| **Related** | `docs/architecture/*`, `docs/research/*` |
| **Revision** | 2026-12-06 (proposed): the CLI surface (§7, §8.1, §8.10–8.11, §10, §12, §13, §18–20) is updated to the implemented Person B terminal UX. Pending ADR-000 sign-off by both developers on decisions D1–D5 (`docs/contract-requests.md`, added with the terminal UX PR). Game rules (§9) are unchanged. |
| **Rule** | This PRD is normative. Conflicts resolve in this order: PRD → MODULE_CONTRACTS → DATA_MODELS → research docs. |

---

## 1. Vision

**CommitQuest turns your real GitHub work into a character you want to check on.** Every commit, review, issue, and merged PR feeds XP, stats, streaks, loot, quests, and auto-resolved battles. It is a local-first CLI: fast, private, scriptable, and fun in the terminal.

**One-liner:** *Your commit history, but it levels up.*

**Elevator pitch:** Developers already do the work. CommitQuest makes the invisible progress visible and gives it a story — without asking for a new habit, a browser tab, or an account.

---

## 2. Problem & opportunity

**Problem**

- GitHub's contribution graph is motivating but shallow: a wall of green with no progression, identity, or narrative.
- Existing gamification is either web-only, requires manual logging (Habitica), or is a one-time novelty (GitHub Wrapped).
- Developers live in the terminal; context-switching to a web dashboard breaks flow.

**Opportunity**

- A terminal-native RPG that reads activity automatically has near-zero friction.
- No backend and no telemetry is a trust advantage.
- The repo already has content (monsters, items, classes, achievements) and a design doc — the missing piece is a real engine + polished CLI.

---

## 3. Personas

| Persona | Context | Wants | Fears |
|---|---|---|---|
| **The Streak Seeker** (Priya, 24, junior) | Commits most days, motivated by streaks | Quick daily check, visible progress, gentle nudges | Losing a streak; complexity |
| **The Reviewer** (Marcus, 35, senior) | Reviews more than codes | Credit for reviews/issues, not just commits | Grind; childish tone |
| **The Terminal Native** (Aiko, 29, staff) | Lives in `gh`/`lazygit` | Speed, `--json`, no telemetry, keyboard-only | Slow/bloated tools; lock-in |
| **The Content Contributor** (Sam, 20, OSS) | Wants to add monsters/items | Clear schema, validation, easy PRs | Breaking formats |
| **The Spectator** (Dev, 27, casual) | Curious, low commitment | Fun demo without auth | Handing over a token |

---

## 4. Goals & non-goals

### Goals (v1.0)

1. **Zero-config value:** `npx commitquest` → onboarding → dashboard in < 2 minutes.
2. **Accurate, idempotent progression** from real GitHub activity (last 30 days detailed; up to 90-day backfill).
3. **A game loop that feels alive:** XP/levels, stats, streaks, class, quests, achievements, loot, and auto-battles.
4. **A delightful terminal UX** that degrades cleanly to plain text and `--json`.
5. **Trust:** local-only data, no telemetry, safe auth, explainable awards.
6. **Contributor-friendly content:** validated JSON, documented schema, easy additions.
7. **Two-developer parallelism** with a frozen engine/CLI contract.

### Non-goals (v1.0)

- Multiplayer, leaderboards, or social features.
- Web UI, mobile app, or hosted service.
- Real-time streaming or push notifications.
- Manual time tracking / non-GitHub activity.
- Precise historical detail older than the 30-day event window (aggregates only, labeled).
- CI status as a gameplay modifier (not available from public events; requires Checks API — post-v1).
- Anti-cheat beyond idempotency and caps (it's your character; don't cheat yourself).
- A full-screen mouse-driven TUI or pixel art.
- Automatic posting to GitHub (no comments/commits written by the tool).

---

## 5. Principles

1. **Local-first & private** — data stays on disk; no telemetry.
2. **Deterministic** — same PR → same battle; same history → same character.
3. **Explainable** — every XP award traces to an activity and a rule.
4. **No double rewards** — one activity, one award; one PR, one battle.
5. **Graceful** — every screen works in plain mode; every error has a fix.
6. **Respect the player's time** — dashboard in one command; sync in seconds; no nagging.
7. **Content is data** — new monsters/items/quests ship as JSON, not code.

---

## 6. Success metrics

Since there is no telemetry, metrics are qualitative + opt-in:

| Metric | Target | How measured |
|---|---|---|
| Time to first dashboard | < 2 min | usability tests |
| Onboarding completion | ≥ 80% of testers | moderated tests |
| Sync reliability | ≥ 99% successful (no partial awards) | logs/fixtures |
| Idempotency | 0 double awards in tests | test suite |
| Performance | targets in `SYSTEM_ARCHITECTURE §8` | benchmarks |
| Content validation | 100% of `data/**` valid in CI | CI |
| Test coverage (domain) | ≥ 85%; overall ≥ 70% | coverage |
| Accessibility | all screens readable with `NO_COLOR`, `--ascii` and plain (piped) output | matrix tests |
| Contributor PRs | first external content PR merged | repo |

---

## 7. User journeys

### 7.1 First run (happy path)

1. `npx commitquest` (or `commitquest init`) → animated logo; `s` skips the intro.
2. Rules card: how commits, PRs, reviews and issues become XP, stats, quests and bosses.
3. Sign in to GitHub. The terminal UX shows a device code and URL; the auth source is open (§19, request R1): an OAuth device flow, or env `GITHUB_TOKEN` → keychain → `gh auth token` with guidance.
4. First sync with live progress: authenticate → commits → pull requests → reviews → issues → calculate.
5. Reveal: the character sheet ("**Frontend Knight**, Level 3") + dashboard.
6. Hint: "Merge a PR to summon your first boss." Onboarding is resumable: quitting mid-way resumes at the same step.

Timezone and private-scope choices move to `config`/engine defaults (system timezone, private off); see §19.

### 7.2 Daily check

1. `commitquest` (default) → dashboard, auto-syncs if stale and TTY.
2. Sees streak, XP progress, claimable quests, last battle.
3. `commitquest quests` → active and completed quests. (Claiming from the CLI is deferred; see §19.)
4. Quits; no background process.

### 7.3 After a merge

1. `commitquest sync` → new merge detected → battle resolves → loot + XP.
2. Dashboard shows "Defeated Merge Conflict Dragon", new item, level-up.
3. Re-running sync awards nothing (idempotent).

### 7.4 Scripting/CI

1. `commitquest profile --json` → stable envelope, no ANSI, exit code.
2. `GITHUB_TOKEN=... commitquest sync --json` in CI.
3. Non-zero exit codes distinguish auth/rate-limit/data errors.

### 7.5 Contributor adds a monster

1. Adds `data/monsters/rubber-duck-hydra.json` + optional item.
2. `npm test` validates schema, IDs, cross-references.
3. Opens PR; CI runs on all paths (fixing today's `data/**`-only trigger).

### 7.6 Recovery

1. Sync interrupted (Ctrl+C / crash).
2. Next run replays journal tail; no duplicate XP.
3. `commitquest doctor` explains state, coverage, auth, rate limit; `--repair` fixes a corrupt tail/snapshot. (**Deferred**, D4: the engine's `doctor()` exists; the CLI command is not in the v1 terminal UX.)

---

## 8. Functional requirements

Legend: **P0** = MVP, **P1** = v1.0 launch, **P2** = post-launch. Every requirement is testable; acceptance criteria are the minimum to pass.

### 8.1 Onboarding & auth

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-AUTH-1 | P0 | Resolve auth in order env `GITHUB_TOKEN` → OS keychain → `gh auth token` → prompt. | With each source available, `init` succeeds; with none, exit 3 with a fix hint. |
| FR-AUTH-2 | P0 | Validate the token and show the authenticated login. | Invalid token → `CQ_AUTH_INVALID`, exit 3, no data written. |
| FR-AUTH-3 | P1 | `login` / `logout` manage the session without printing a token (`auth status` deferred, D4). | Token never appears in stdout/log; logout removes it. |
| FR-AUTH-4 | P1 | Private activity is opt-in and clearly labeled. | Default excludes private; `--include-private` requires scope and marks coverage. |
| FR-AUTH-5 | P0 | Offline demo mode. | `commitquest demo` plays a deterministic showcase with no network. An offline demo *character* (`init --demo`) is deferred (D4). |
| FR-AUTH-6 | P1 | Scope guidance in errors (and in `doctor` when it lands). | Missing scope names the exact scope and links docs. |

### 8.2 Initialization

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-INIT-1 | P0 | `init` creates state, detects class, and backfills 90 days by default. | State exists; dashboard shows level/class; `--backfill-days` respected (0–365). |
| FR-INIT-2 | P0 | Refuse to overwrite existing state without `--force`. | Second `init` → `CQ_ALREADY_INITIALIZED`, exit 5. |
| FR-INIT-3 | P1 | Resume safely if interrupted. | Kill mid-init → next `init`/`sync` recovers, no duplicates. |
| FR-INIT-4 | P1 | Show a reveal (class + level) and the first quests. | Snapshot test of the reveal; quests present. |

### 8.3 Sync

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-SYNC-1 | P0 | Incremental sync uses REST events with ETag and pagination (≤3 pages). | 304 path fetches nothing new; pagination ends correctly. |
| FR-SYNC-2 | P0 | Backfill uses GraphQL contributions only for days not covered by events. | No day counted twice; coverage labels correct. |
| FR-SYNC-3 | P0 | Normalize + dedupe; re-sync is idempotent. | Running sync twice yields 0 new activities/awards the second time. |
| FR-SYNC-4 | P0 | Process chronologically; compute streak multiplier at event time. | Out-of-order fixtures produce correct awards. |
| FR-SYNC-5 | P0 | Resolve battles for merged PRs once each. | Same PR → one battle, same seed/outcome across runs. |
| FR-SYNC-6 | P1 | Progress reporting and `--json` result. | Phases emitted; `SyncResult` schema-valid. |
| FR-SYNC-7 | P1 | Rate-limit handling with reset time. | 403/429 → `CQ_RATE_LIMIT`, exit 4, reset shown, local data intact. |
| FR-SYNC-8 | P1 | Safe cancel; no partial awards. | Ctrl+C → exit 130; state consistent. |
| FR-SYNC-9 | P2 | Background/auto-sync. | Opt-in; never blocks quit. |

### 8.4 XP, levels, stats

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-XP-1 | P0 | Award XP per §9 table with caps and multipliers. | Fixture awards match expected integers. |
| FR-XP-2 | P0 | Log every award in the journal; state is a fold. | Rebuild from journal equals snapshot. |
| FR-XP-3 | P0 | Level curve per §9.1; level-ups reported. | Boundary fixtures (99/100/283) correct; multi-level jump handled. |
| FR-XP-4 | P0 | Stats per §9.3, bounded and explainable. | The engine explains formula + inputs; values match fixtures. (CLI `stats --explain` deferred, D4.) |
| FR-XP-5 | P1 | No retroactive rewrites when rules/content change. | Old awards unchanged; new rules apply to new events only. |
| FR-XP-6 | P1 | Anti-inflation: bot/merge-commit filters, commit caps. | Bots and merge commits excluded; caps enforced. |

### 8.5 Streaks, class, buffs

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-STREAK-1 | P0 | Current/longest streak from local activity days. | Consecutive/missed-day fixtures correct across timezones. |
| FR-STREAK-2 | P0 | Multiplier per §9.2 applied at award time. | 9-day fixture → 1.45×; stored in award. |
| FR-STREAK-3 | P1 | "Focused" is a label only (no double bonus). | No extra XP at 7 days vs. formula. |
| FR-CLASS-1 | P0 | Detect class from file extensions; fallback Full Stack Ranger. | Fixtures per class; empty data → fallback. |
| FR-CLASS-2 | P1 | Stability: change only on a clear lead. | Flip-flop fixture keeps current class; history recorded. |
| FR-BUFF-1 | P1 | Display derived buffs/labels. | Focused label appears at threshold; no stat effect. |

### 8.6 Battles

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-BATTLE-1 | P0 | One deterministic battle per merged PR (event detail only). | Same PR → identical rounds/outcome; aggregate merges do not battle. |
| FR-BATTLE-2 | P0 | Challenge score + tier + seeded monster per §9.4. | Fixture PRs map to expected tiers; monster belongs to tier. |
| FR-BATTLE-3 | P1 | Win grants loot + small XP; loss has no penalty. | Reward/penalty rules enforced. |
| FR-BATTLE-4 | P1 | Battle detail + history views. | `battles`, `battles <id>` render/JSON. |
| FR-BATTLE-5 | P2 | Interactive round reveal. | Ink shows rounds; plain prints log; same outcome. |

### 8.7 Items & equipment

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-ITEM-1 | P0 | Loot drops seeded by content `drop_chance`. | Same seed → same drop. |
| FR-ITEM-2 | P0 | Equip/unequip by slot (from the `inventory` screen); bonuses affect stats. | Equipping changes effective stats; invalid slot rejected. |
| FR-ITEM-3 | P1 | Unique items never duplicate. | Second drop of owned unique is skipped. |
| FR-ITEM-4 | P1 | Inventory view with rarity/slot/bonus. | Renders 0/1/many; JSON schema-valid. |
| FR-ITEM-5 | P2 | Consumables/effects. | Deferred. |

### 8.8 Quests

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-QUEST-1 | P0 | Daily/weekly quests progress from derived counters and reset by period. | Period keys correct; progress resets. |
| FR-QUEST-2 | P0 | Claim completed quests exactly once. | Double claim → conflict; reward once. |
| FR-QUEST-3 | P1 | Quest board UI + filters + expiry. | Renders active/completed/claimed/locked. |
| FR-QUEST-4 | P2 | Story quests from issues and auto-claim. | Later. |

### 8.9 Achievements

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-ACH-1 | P0 | Evaluate achievements after each sync; unlock once. | Duplicate sync unlocks nothing new. |
| FR-ACH-2 | P1 | XP/items granted via journal. | Reward traceable; idempotent. |
| FR-ACH-3 | P1 | Achievement list + detail; hidden ones masked. | Renders; hidden text not leaked. |

### 8.10 Views & UX

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-UI-1 | P0 | Dashboard with character, XP, stats, streak, last battle, quests. | Mockup parity at 80 cols; narrow mode at 40. |
| FR-UI-2 | P0 | Profile view (`profile`/`sheet`); `stats` and `status` views deferred (D4). | Renders plain + JSON. |
| FR-UI-3 | P1 | Inventory, quests, achievements, battles interactive screens. | Keyboard nav; esc/q exit; state preserved. |
| FR-UI-4 | P1 | Graceful degradation: `NO_COLOR`, no Unicode, `TERM=dumb`, non-TTY. | Snapshot matrix passes; no ANSI in pipes. |
| FR-UI-5 | P1 | Actionable empty/loading/error states. | Every state has copy + next command. |
| FR-UI-6 | P2 | Themes. | Later. |
| FR-UI-7 | P1 | Live activity feed (`watch`): contributions turn into rewards as they arrive. | Replays recent activity; `--live` when the engine supports it; `s` skips. |
| FR-UI-8 | P1 | Boss battle screen (`battle [id]`) with rounds, victory, level-up and item unlock. | Any key jumps to the result; `--no-animation` prints the final transcript. |

### 8.11 Scripting & diagnostics

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-JSON-1 | P0 | Every read command supports `--json` with a stable envelope. | Schema-valid; no prompts/ANSI. |
| FR-JSON-2 | P1 | Mutations support `--dry-run`. | No writes; returns would-be result. (**Open**, §19: not in the v1 terminal UX.) |
| FR-DOC-1 | P0 | `doctor` checks auth, scopes, rate limit, storage, coverage, integrity. (CLI command **deferred**, D4.) | Redacted report; `--repair` fixes recoverable issues. |
| FR-ERR-1 | P0 | Stable exit codes per §13. | Table-driven tests. |
| FR-CFG-1 | P1 | `config get/set` with validation; no secrets. | Unknown key rejected; secrets disallowed. |
| FR-EXP-1 | P2 | Export/import backup. | Round-trip state. |

### 8.12 Content pipeline

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| FR-CONTENT-1 | P0 | Validate `data/**` with Ajv + semantic checks on every test/CI. | Invalid fixtures fail with file+path. |
| FR-CONTENT-2 | P0 | Stable IDs (explicit or filename-derived); unique. | Duplicate/malformed IDs fail. |
| FR-CONTENT-3 | P1 | Additive schema fields with legacy support. | Old files still load; migration adds `id`/`slot`. |
| FR-CONTENT-4 | P1 | Quest content type + seed quests. | Quests load and rotate. |

---

## 9. Canonical game rules

> These numbers are normative. Change via ADR + version bump; historical awards keep their values.
> Decisions that pin values this section leaves open are recorded in [`docs/adr/ADR-0001-canonical-rules.md`](adr/ADR-0001-canonical-rules.md). The level values are also in `test/fixtures/levels.fixture.json`, which tests read instead of copying.

### 9.1 Levels

`totalXpForLevel(L) = round(100 × (L − 1)^1.5)`, with `L1 = 0`.
`levelFromXp(x)` = largest L with `totalXpForLevel(L) ≤ x`, capped at **level 99** (XP continues to accumulate; level stays 99).

> Resolution note: an earlier draft used `100 × L^1.5` with a special-cased L1, which made the first level the longest and the first increment non-monotonic. The canonical curve shifts the index so per-level XP increases smoothly. `L3 = 283` is the value previously mislabeled `L2`.

| Level | Total XP | XP for this level |
|---|---|---|
| 1 | 0 | 100 |
| 2 | 100 | 183 |
| 3 | 283 | 237 |
| 4 | 520 | 280 |
| 5 | 800 | 318 |
| 6 | 1,118 | 352 |
| 7 | 1,470 | 382 |
| 8 | 1,852 | 411 |
| 9 | 2,263 | 437 |
| 10 | 2,700 | 462 |
| 11 | 3,162 | 486 |
| 12 | 3,648 | 509 |
| 13 | 4,157 | 530 |
| 14 | 4,687 | 551 |
| 15 | 5,238 | 571 |
| 16 | 5,809 | 591 |
| 17 | 6,400 | 609 |
| 18 | 7,009 | 628 |
| 19 | 7,637 | 645 |
| 20 | 8,282 | 662 |

UI shows `xp.total`, `intoLevel = total − totalXpForLevel(level)`, `nextLevelXp`, and percent `intoLevel / (next − current)`.

### 9.2 XP awards

| Activity | Base XP | Notes |
|---|---|---|
| Commit (pushed) | 10 | First 20 commits/day full; then 1 XP each up to 40/day |
| PR opened | 15 | Once per PR |
| PR merged | 50 | Authored by user |
| PR reviewed | 15 | Once per review (not per comment) |
| Issue opened | 10 | Once |
| Issue closed | 10 | Once |
| Battle victory | +10 | Per won battle |
| Aggregate backfill day | `min(count, 20) × 1` | ≤ 20/day; labeled legacy |
| Aggregate backfill summary | PR 20, review 3, issue 3 | Window totals; labeled legacy |

**Multiplier (stored per award):**

`awardedXp = round(base × streakMultiplier × (1 + itemXpBonus))`

- `streakMultiplier = min(2.0, 1 + 0.05 × currentDays)` (day 1 = 1.05, day 20+ = 2.0).
- `currentDays` is the streak **as of the activity's local date**.
- Item `xp_bonus` effects are additive and capped at +20%.
- No class XP bonus in v1. No global events in v1.

**Exclusions:** bot accounts, merge commits ("Merge pull request…"), reverts count normally, force-push does not remove past awards, private repos only when opted in.

**Daily caps:** first 20 commits/day at full XP, next 20 at 1 XP each, beyond 40 zero → max 220 base XP/day from commits (before the streak multiplier and item bonus; ADR-0001 D2). Other activities are uncapped but naturally bounded.

### 9.3 Stats

Window = 30 days unless configured.

| Stat | Formula (base) | Meaning |
|---|---|---|
| STR | `10 + round(6 × log2(1 + commits/25))` | commit volume |
| INT | `10 + round(6 × log2(1 + reviews/10))` | reviews given |
| DEX | `10 + round(6 × log2(1 + streakDays/3))` | streak length |
| CON | `10 + round(6 × log2(1 + repos/2))` | repo diversity |

- `effective = clamp(0, 99, base + class + items + buffs)`.
- Class grants +3 to its `primary_stat`.
- Items grant flat `stat_bonus`/`flat` effects; percent effects apply to base, rounded.
- `stats --explain` prints formula, inputs, and each bonus source.

### 9.4 Combat

**Challenge score** (per merged PR):

`score = clamp(10 + round(0.02×linesChanged) + 2×filesChanged + 3×reviewCount + 5×languageDiversity, 5, 100)`

| Tier | Score |
|---|---|
| easy | 5–29 |
| medium | 30–59 |
| hard | 60–84 |
| boss | 85–100 |

- Monster: seeded pick among content monsters of that tier (fallback: nearest tier), seeded by `hash(prNodeId)` (FNV-1a of `battle:<prNodeId>`, mulberry32; ADR-0001 D5).
- Player snapshot (as of merge): `maxHp = 50 + 5×level + 2×CON`; `atk = 5 + 1.5×STR + weaponFlat`; `def = 0.2×STR + 0.3×CON + gearDef`; `crit% = min(40, 5 + DEX)`.
- Rounds: player first; seeded variance 0.85–1.15; crit ×1.5; `damage = max(1, round(atk×variance − def×0.5))`; max 30 rounds; tie-break by HP%.
- Rewards: win → +10 XP, seeded loot roll, achievement progress. Loss → no XP, no item loss, flavor text. One battle per PR, ever.
- **Auto-battle**: the outcome is simulated; interactive screens only reveal rounds (no player choices), preserving determinism.

### 9.5 Streaks

- Qualifying activity (default any of commit/PR/review/issue) marks the local date active.
- `currentDays` = consecutive active dates ending today or yesterday (grace only for "today not yet active").
- Miss a full day → reset to 0; next activity starts at 1.
- `longestDays` = max ever.
- "Focused" label at `currentDays ≥ 7`; **no additional bonus**.
- Backfilled days can reconstruct a streak; labeled `estimated`.
- No streak freezes in v1.

### 9.6 Class detection

- Window 90 days, event coverage.
- Score per class = Σ (touched extension count × class `file_patterns[ext]`).
- Current class changes only if the leader exceeds current by ≥ 20% **and** has led for ≥ 14 days (tracked); otherwise provisional.
- No evidence → `full-stack-ranger`; aggregate-only history → provisional.

### 9.7 Items, rarities, slots

- Rarities: `common`, `uncommon`, `rare`, `epic`, `legendary`.
- Slots: `weapon`, `offhand`, `head`, `body`, `trinket`; legacy items default `none` until migrated.
- One item per slot; equipping into an occupied slot swaps atomically.
- Unique items cannot duplicate; duplicate unique drops are skipped.
- Inventory soft cap 50; overflow goes to a stash (never lose items); UI shows both.

### 9.8 Quests

- 3 daily + 3 weekly active, drawn deterministically from the pool by period key.
- Daily resets at local midnight; weekly at ISO week boundary.
- Completion from derived counters; claiming is manual (`quests claim`), exactly once.
- Rewards per content; XP via ledger.
- Story quests: one active from the player's own closed issues (v1: optional; P2 for auto-generation).

### 9.9 Achievements

- Evaluated after each sync and after claims/equips where relevant.
- Unlock once; XP/item rewards journaled.
- Hidden achievements show as "???" until unlocked.
- Seed set in §15.

---

## 10. CLI surface

```
commitquest                       # dashboard (first run starts onboarding)
commitquest init                  # onboarding: logo, rules, sign-in, first sync, reveal
commitquest login | logout        # sign in / out of GitHub
commitquest sync [--user <login>] # fetch + award (idempotent); --user pending R2
commitquest profile | sheet       # character sheet
commitquest watch [--live]        # live activity feed
commitquest battle [id]           # fight the boss a merged PR summoned
commitquest inventory             # browse; equip/unequip with keys
commitquest quests [--status active|done]  # active / completed quests
commitquest achievements          # unlocked, in progress, locked
commitquest config [key] [value]  # settings: animation, color, ascii
commitquest demo [--fast]         # offline showcase
commitquest help [command]
commitquest --version | --help
```

**Global flags:** `--json`, `--no-color`, `--ascii`, `--no-animation`, `--debug`.

**Deferred (D4, pending sign-off):** `stats [--explain]`, `status [--period]`, `quests claim <id>`, `inventory inspect|equip|unequip` subcommands, `battles` list, `auth status`, `doctor`, `export`, and the flags `--plain`, `--yes`, `--verbose`, `--timezone`, `--include-private`, `--backfill-days`. The Engine API keeps the capabilities behind them (MODULE_CONTRACTS §3).

**Defaults:** no args → dashboard (onboarding on first run). Non-TTY, `CI` or `TERM=dumb` → plain. `NO_COLOR`/`TERM=dumb` respected. `--json` never prompts.

---

## 11. Content requirements

- `data/monsters`, `items`, `achievements`, `classes`, `quests` each ≥ 10 entries for launch (classes ≥ 4, quests ≥ 12).
- Every entry has a stable ID, description, and version.
- Cross-references valid (loot → items, quests → items, classes → stats).
- Tone: playful, inclusive, never disparaging; no real people/companies.
- Content validated in CI; contributor docs + example.
- Existing content migrated (IDs, slots) without breaking.

---

## 12. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Targets in `SYSTEM_ARCHITECTURE §8` |
| Reliability | Idempotent sync; crash-safe journal; atomic snapshot; no partial awards |
| Portability | Windows 10+, macOS 12+, Linux; Node ≥ 22; Windows Terminal + cmd (ASCII fallback) |
| Accessibility | `NO_COLOR`/`--no-color`, `--ascii`, plain output when piped or `TERM=dumb`, no color-only meaning, screen-reader-friendly plain mode, `--no-animation` |
| Privacy | Local-only; no telemetry; redacted logs; tokens never printed |
| Security | Keychain/env tokens; least privilege; HTTPS; no `eval`; slug-validated IDs |
| Maintainability | Contracts + ADRs; domain pure; DI; ≥ 85% domain coverage; lint/typecheck |
| Scriptability | `--json` envelope; stable exit codes; no prompts in non-TTY |
| Docs | README quickstart, commands, scopes, troubleshooting; CONTRIBUTING content guide |

---

## 13. Exit codes

**Proposed (decision D1, pending sign-off):** the CLI's process exit codes follow the terminal UX spec.

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Usage error, unknown command, or unexpected error |
| 2 | Auth (missing/invalid/scope) |
| 3 | GitHub rate limit |
| 4 | GitHub/network |
| 5 | Not found |
| 6 | Invalid local state: not initialized, conflict, lock, corruption, migration |
| 130 | Cancelled |

Previous table (still used by `src/shared/errors.js` `EXIT_CODES` until D1 is settled): 1 state/content/conflict/lock, 2 usage, 3 auth, 4 GitHub/network/rate limit, 5 not initialized, 6 corruption/migration, 130 cancelled. `--json` errors carry the shared `CQ_*` code either way.

---

## 14. Risks & mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| GitHub 300-event/30-day limit | Incomplete history | GraphQL backfill with labels; no fake precision |
| Rate limits | Sync failures | ETag, throttling/retry, 5k auth, honest reset messages |
| Token mishandling | Security incident | Keychain/env only; redaction; no logs |
| Cheating via backfill | Meaningless progression | Capped legacy XP; labels; no aggregate battles |
| Ambiguous timezones/DST | Wrong streaks | Explicit IANA local-date math + fixtures |
| Content imbalance | Boring/trivial game | Config-driven formulas; balance fixtures; content review |
| TUI portability | Broken UI | Capability detection; plain fallback; CI matrix |
| Scope creep (leaderboards, web) | Never ships | Non-goals enforced; P0 gate |
| Two-dev merge conflicts | Rework | Frozen contracts; ownership; fake engine; integration schedule |
| npm name taken | Launch delay | Verify early; scope fallback |
| Rule changes rewrite history | Trust loss | Immutable awards; `rulesVersion`; ADR |

---

## 15. Seed content (launch minimum)

**Monsters (tiers):** Null Pointer Phantom (easy), Merge Conflict Imp (easy), Off-By-One Goblin (easy), Flaky Test Wraith (medium), Dependency Hydra (medium), Race Condition Rogue (hard), Legacy Code Golem (hard), Monorepo Behemoth (boss), The Outage (boss).

**Items:** Coffee of Infinite Focus (weapon, rare, +5 DEX), Debugger's Lens (offhand, uncommon, +5 INT), CI Shield (offhand, uncommon, CON), Rubber Duck of Wisdom (trinket, common, INT), Refactor Runeblade (weapon, epic, STR), Midnight Deploy Cloak (body, rare, CON), Linter's Monocle (head, uncommon, INT), Keyboard of Many Clicks (weapon, common, DEX).

**Classes:** Frontend Knight (DEX), Backend Wizard (INT), DevOps Ranger (CON), Full Stack Ranger (balanced fallback).

**Achievements:** First Blood, Reviewer, Polyglot, Streak Master, Boss Slayer, Completionist, Night Owl (commit after midnight local), Early Bird, Merge Streak (5 merges in a week), Clean Sweep (all dailies), Monster Hunter (25 battles), Lore Keeper (all achievements).

**Quests:** push 1 commit, review 1 PR, close 1 issue (daily); merge 3 PRs, review 5 PRs, contribute to 3 repos (weekly); fix a flaky test, ship a feature, pay down a TODO (story seeds).

---

## 16. Release plan

| Milestone | Scope | Exit criteria |
|---|---|---|
| **M0 Contracts** | shared types, fake engine, ADRs, CI skeleton | contract tests pass; CLI renders fake data |
| **M1 Core loop** | init/demo, sync (events), XP/levels, dashboard, JSON | end-to-end demo character; idempotent sync |
| **M2 Game systems** | streaks, stats, class, battles, loot, inventory, achievements | fixtures for each; plain + interactive views |
| **M3 Polish** | quests, doctor, error states, a11y, docs, content | quality gates; UX review |
| **M4 Launch** | npm publish, README, demo GIF, release notes | launch checklist (§18) |

---

## 17. Out of scope (explicit)

Leaderboards, accounts, cloud sync, web/mobile, GitHub comments/actions from the tool, CI-status gameplay, multiplayer, real-time notifications, plugins, themes, localization (v1), mouse-first TUI, cryptocurrency/NFT anything.

---

## 18. Definition of Done / launch checklist

- [ ] All P0 requirements pass acceptance criteria.
- [ ] Contract tests pass for real + fake engines.
- [ ] Unit/integration/e2e green on Windows/macOS/Linux × Node 22/24.
- [ ] Lint + typecheck + content validation in CI on all paths.
- [ ] Domain coverage ≥ 85%.
- [ ] Idempotency and crash-recovery fixtures pass.
- [ ] Accessibility matrix: `NO_COLOR`, piped/plain output, 40/80/120 cols, `--ascii` (no Unicode), `TERM=dumb`.
- [ ] `--json` schemas stable; exit codes documented.
- [ ] README quickstart + scopes + troubleshooting; CONTRIBUTING content guide.
- [ ] Content minimums met; tone review.
- [ ] No secrets in logs/errors; token handling reviewed.
- [ ] Performance targets measured.
- [ ] npm package name verified; `npm pack` inspected; install from tarball works.
- [ ] Demo mode works offline.
- [ ] Launch notes + demo assets.

---

## 19. Open questions

1. npm package name availability (`commitquest` vs scoped).
2. Keychain library (`@napi-rs/keyring`) validation on all OSes; fallback behavior.
3. Auto-claim quests vs manual (default manual; revisit after usability tests).
4. Seasons: calendar quarters vs rolling 90 days (v1: calendar quarter, display only).
5. Whether aggregation-based legacy XP should be lower (currently modest).
6. Icon/emoji policy (default glyphs, never emoji-only).
7. Should `sync` on dashboard be opt-out by default? (default auto when TTY + stale).
8. Sign-in: OAuth device flow, or token sources only (env → keychain → `gh`)? (request R1)
9. Which deferred commands return after v1 (`stats`, `status`, `doctor`, `export`, `quests claim`), and is claiming manual in the UI? (D4)
10. Is `--dry-run` (FR-JSON-2) still wanted for v1?
11. Where do timezone and private-scope choices live without the onboarding steps (config only)?

---

## 20. Appendix — examples of acceptance fixtures

- **Level:** total XP 282 → L2; 283 → L3; 362 → L3 at 33%; 3647 → L11; 3648 → L12 (`test/fixtures/levels.fixture.json`).
- **Streak:** active Dec 1–5 → current 5, multiplier 1.25; skip Dec 6, active Dec 7 → current 1.
- **Award:** 9-day streak, merged PR → `round(50 × 1.45) = 73` (item bonus 0).
- **Dedupe:** sync twice over the same 5 events → second run `newActivities = 0`.
- **Battle:** PR node `PR_x`, seed stable → same JSON battle twice (excluding timestamps).
- **Backfill:** 90 days, 40 active days, 300 total contributions → ≤ 20/day legacy XP; no battles.
- **Class:** 60% `.tsx` over 90 days → Frontend Knight; no files → Full Stack Ranger.
- **Time:** `Asia/Kolkata` activity at 23:30 UTC on Dec 4 is local Dec 5; daily quest keys use Dec 5.
- **JSON:** `profile --json | jq .ok` is `true`; no ANSI; exit 0.
- **Error:** no token → exit 2 (proposed §13), `CQ_AUTH_MISSING`, hint includes `commitquest login`.
