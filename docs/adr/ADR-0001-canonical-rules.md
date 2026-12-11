# ADR-0001: Canonical rules reconciliation

- **Status:** Proposed. Needs approval from both developers (issue #34 acceptance criteria).
- **Date:** 2026-12-11
- **Issue:** #34
- **Scope:** rules only. This ADR changes no product code or CLI behaviour.

## Context

`docs/PRD.md` section 9 is the normative rule set, but a few values in it were wrong and a few rules were left
open. The engine issues (#31, #32, #33, #37, #38, #40) need one answer for each before their code can be
reviewed against it. This record gives that answer, says why, and lists what it affects. Where the PRD already
decides something, this ADR points to it instead of restating it differently.

Precedence is unchanged: the PRD wins, and this ADR fills the gaps the PRD leaves. A later change to any
decision here needs a new ADR and a rules version bump; awards already written keep their values.

## Decisions

### D1. Level curve and cap

- `totalXpForLevel(L) = round(100 × (L − 1)^1.5)`, `L1 = 0`, capped at **level 99**. XP keeps accumulating at
  the cap; the level stays 99.
- The PRD table had three wrong cells. Corrected: L11 needs 486 XP (not 475), **L12 starts at 3,648** (not
  3,637) and needs 509, L20 needs 662 (not 663). The appendix example now reads `3647 → L11, 3648 → L12`.
- The values live once, in `test/fixtures/levels.fixture.json` (all 99 thresholds plus boundary cases). Tests
  read the fixture; they do not copy numbers.

*Rationale:* the formula is the source of truth; the table was hand-computed. *Impact:* #32's level code and
tests must match the fixture.

### D2. XP rounding, commit cap and streak multiplier

- `awardedXp = round(base × streakMultiplier × (1 + itemXpBonus))`, rounded half up to an integer (JavaScript
  `Math.round` on a positive number). The stored award keeps `baseXp`, `multiplier` and `awardedXp`.
- Commits per local day: the first 20 earn 10 XP each, the next 20 earn 1 XP each, any beyond 40 earn 0, so
  commits can earn at most **220 base XP** a day. The count is per local calendar date, in commit order. The
  cap applies to base XP, before the streak multiplier and item bonus. Each push is one award, rounded once, so
  the daily total depends on how commits are grouped into pushes: at the top modifiers (2.0 × 1.2) one
  40-commit push earns `round(220 × 2.4) = 528`, 40 one-commit pushes earn `20 × 24 + 20 × 2 = 520`, and the
  most any grouping can earn is **530** (for example, a 20-commit push for 480 plus ten 2-commit pushes for 5
  each). The PRD's "max 220 XP/day" means base XP.
- `streakMultiplier = min(2.0, 1 + 0.05 × currentDays)`, where `currentDays` is the streak as of the
  activity's own local date. "Focused" (7+ days) is a label only.
- Item `xp_bonus` is additive and capped at +20%. There is no `xp_bonus` field in item content today, so
  `itemXpBonus` is 0 until content adds one.

*Rationale:* these are PRD section 9.2, pinned to exact integer behaviour so two implementations agree.
*Impact:* #32 (rules), #33 (sync applies them).

### D3. Streak days and reset

- A local date is active when it has at least one qualifying activity: a commit, an opened or merged PR, a
  review, or an opened or closed issue.
- Local dates use an explicit IANA time zone from configuration. Code never reads the host time zone; tests
  always pass a zone.
- `currentDays` counts consecutive active dates ending today, or ending yesterday when today has no activity
  yet (the only grace). Missing a whole day resets it to 0, and the next activity starts it at 1.
- `longestDays` is the longest run ever. Days rebuilt from aggregate backfill count toward streaks and are
  labelled `estimated`.

*Rationale:* PRD section 9.5, with the grace rule stated exactly. *Impact:* #32, #31 (DEX uses `currentDays`).

### D4. Journal file and stable ids

- Journal files are `journal-YYYY-MM.jsonl`, named by the **UTC** month of the write, never older than the
  newest existing file. Entries are ordered by a global, increasing `seq`.
- Every fact has a stable, namespaced id derived from its source, so writing it again is a no-op:

  | Fact | Id |
  |---|---|
  | Activity | `act:<source>:<github id>` |
  | Activity XP | `award:<activity id>:<kind>` |
  | Battle | `battle:<PR node id>` |
  | Battle XP | `award:battle:<PR node id>` |
  | Loot drop | `item:battle:<PR node id>` |
  | Achievement unlock | `ach:<achievement id>` |
  | Achievement XP / item | `award:ach:<achievement id>` / `item:ach:<achievement id>` |
  | Quest claim | `quest:<quest id>:<period key>` |
  | Quest XP | `award:quest:<quest id>:<period key>` |
  | Backfill XP | `award:backfill:day:<local date>`, `award:backfill:summary` |
  | Buff | `buff:<id>` |
  | Manual adjustment | `adj:<id>` |
  | Late-activity XP correction | `award-adj:<award id>:<new multiplier>` |
  | PR identity learned later | `pr-id:<activity id>` |
  | PR details learned after that | `pr-id:<activity id>:details:<field,...>` |
  | Private copy of an activity | `private:<activity id>` |
  | Schema a newer store wrote with (store only) | `set:migration:<schema version>` |

- Equip and unequip are state changes, not facts, but each operation still needs a stable id: the caller
  passes `equip:<operation id>`, generated once per user action and reused on retry, so a retried equip is
  skipped instead of undoing a later unequip. The store rejects an equip or unequip without one; it never
  makes up a counter id for them.
- Replacing `character`, `streak` or `coverage` is journaled as a `state_set` entry in the same write group as
  the facts it goes with, so a crash after the append replays it too. Its id is stable, never a counter:
  `set:op:<operation id>`, which the caller always passes: generated once per change and reused only to retry
  that change. A retry is skipped instead of replayed over a newer value, and every new change applies, even
  one back to an earlier value. The id is never derived from the values.
- A merge written before its PR node id was known gets a `pr_identity` entry when a later copy brings the id,
  whether or not its battle settles in that sync. It also keeps the details that copy added (lines changed, for
  example), and while the battle is pending, details a later copy adds are kept in their own entry, named for the
  fields it fills. These change no state and award nothing; sync reads them to plan and settle the battle
  (`battle:<PR node id>`) on any later run, even one that fetches nothing. A node id or details from a private
  copy are kept only with the private-activity opt-in.
- Privacy is classified per activity and only ever tightens. A private copy of an activity recorded as public
  leaves a `private_mark` (`private:<activity id>`), with or without the opt-in and holding nothing from the
  copy. So does a private copy that a run without the opt-in refuses, though the activity itself is never
  recorded: a later copy of the same event is then treated as private even if it says public, refused without
  the opt-in and recorded as private with it. Without the opt-in, an activity that is private by its record, a mark or a copy in the batch is not
  passed to the award rules (no corrections) or to the battle resolver.

*Rationale:* ids taken from the source make retries and repeated syncs idempotent without trusting the caller.
*Impact:* #38 (store), #33, #37, #40, #31.

### D5. Battle random numbers and the round formula

- **PRNG:** mulberry32. **Seed:** the 32-bit FNV-1a hash of the battle key `battle:<PR node id>`. This is
  the `hash(prNodeId)` of PRD section 9.4: one seed per battle, used for the monster pick and every later draw.
  Game logic never calls `Math.random()`.
- **Draw order** is fixed, so a battle can be replayed from its seed: (1) monster pick, then for each round
  (2) player variance, (3) player crit roll, (4) monster variance, then after the fight (5) the loot roll.
- **Player snapshot at merge time**, from effective stats: `maxHp = 50 + 5×level + 2×CON`,
  `atk = 5 + 1.5×STR + weaponFlat`, `def = 0.2×STR + 0.3×CON + gearDef`, `crit% = min(40, 5 + DEX)`.
  Item content has no flat weapon or armour values today, so `weaponFlat` and `gearDef` are 0 until it does.
- **Monster:** `hp` and `attack` from content. Monsters have no defence or crit in content, so both are 0.
- **Rounds:** the player strikes first. Variance is `0.85 + 0.30 × draw`. A player crit multiplies by 1.5.
  `damage = max(1, round(attack × variance × crit − defenderDef × 0.5))`.
- **End:** whoever reaches 0 HP first loses. After 30 rounds with both alive, the side with the higher
  remaining HP percentage wins; a tie is a loss for the player.
- **Monster pick:** among content monsters whose `difficulty` equals the tier, sorted by id, chosen by draw
  (1). If a tier has none, use the nearest tier, the lower one first.
- **Challenge score:** `clamp(10 + round(0.02×linesChanged) + 2×filesChanged + 3×reviewCount +
  5×languageDiversity, 5, 100)`, with `linesChanged = additions + deletions`. Inputs GitHub does not give for
  the merge event count as 0 and the battle records which inputs were missing.

*Rationale:* PRD section 9.4, with the unspecified parts (hash, draw order, monster defence, tie) pinned so the
same PR always produces the same battle. *Impact:* #40.

### D6. Battle XP versus monster `xp_reward`, and replay

- A won battle earns the flat **+10 base XP** from PRD section 9.2, through the normal award formula (D2). A
  lost battle earns nothing and loses nothing. The merged PR's own 50 XP is awarded either way; it is a
  separate award.
- Monster `xp_reward` is display-only in v1 ("worth N XP"). It does not change the award. Changing that needs
  a new ADR.
- A battle is stored once, with its seed, the rules version (`combatRulesVersion`), the player snapshot, every
  round and the outcome. `battle replay` reads the stored record; it never simulates again, so later stat or
  content changes do not change a past battle.
- **Legacy records.** A battle stored without `rounds` or `combatRulesVersion` (written before these rules)
  is replayed as its stored outcome, monster and XP, with a note that no round log exists. It is never
  simulated again to fill in rounds, and no migration invents them: the stored outcome stays the record.
- Only merged PRs seen as event detail create battles. Aggregate or estimated activity never does.

*Rationale:* keeps a loss painless, keeps combat XP small next to the PR award, and makes history auditable.
*Impact:* #40, #33.

### D7. Loot, slots and inventory

- After a win, draw (5) drops the monster's `drop` item when `draw < drop_chance`.
- Slots are `weapon`, `offhand`, `head`, `body`, `trinket`. Item content gains an optional `slot`; an item
  without one is `none` and cannot be equipped until content gives it a slot (PRD section 9.7).
- Item content gains an optional `unique` flag. A second drop of an owned unique item is skipped.
- One item per slot; equipping into an occupied slot swaps in one journal entry. The inventory holds 50 items;
  further items go to a stash and are never lost.

*Rationale:* PRD sections 8.7 and 9.7, with the missing content fields made optional so current content stays
valid. *Impact:* #40 (and a content follow-up to give every item a slot).

### D8. Thirty-day stats inputs

- The stats window is the trailing **30 local calendar days including today**, in the configured zone.
- Inputs: STR uses commits, INT uses reviews given, CON uses distinct repositories with any activity, all
  counted from event-level activity in the window. DEX uses `currentDays` (D3).
- A merged PR counts once, by PR node id, on the local date it was merged. It does not count toward STR.
- Aggregate backfill days have no per-kind detail, so they do not feed STR, INT or CON. They do count toward
  streaks (D3), so they affect DEX, labelled `estimated`.
- Effective stat: `clamp(0, 99, base + class + items + buffs)`. The class adds **+3 to its `primary_stat`**
  (PRD section 9.3); the class `stat_bonus` in content is display-only in v1.

*Rationale:* the window and the source of each input are explicit, and coarse data never looks precise.
*Impact:* #31.

### D9. Backfill

- GraphQL contribution data is used only for local dates that event data does not cover. A date is never
  counted from both.
- Each uncovered date earns `min(count, 20)` legacy XP once (`award:backfill:day:<date>`), with no streak
  multiplier. The window summary (PR 20, review 3, issue 3, per contribution) is awarded once ever
  (`award:backfill:summary`), at the first backfill. Both are labelled `legacy`. Backfill never creates
  battles.

*Rationale:* PRD sections 8.3 and 9.2 with an id scheme that makes repeated backfills safe. PRD open question 5
(whether legacy XP should be lower) stays open; these values are the current PRD's. *Impact:* #31.

### D10. Class detection

- Window: 90 local days of event coverage. A class's score is the number of touched files whose extension is
  in its `file_patterns` (each pattern weighs 1, since content lists patterns without weights).
- The current class changes only when the leader's score is at least 20% above the current class's **and** it
  has led for 14 days in a row. Until then the result is `provisional`.
- No evidence gives `full-stack-ranger`. Aggregate-only history gives a `provisional` result.

*Rationale:* PRD section 9.6, adapted to the content shape. *Impact:* #31.

### D11. Quests

- Each quest in content gains an optional `goal`: `{ "counter": <name>, "count": <n> }`. Counters:
  `commits`, `prs_opened`, `prs_merged`, `reviews`, `issues_opened`, `issues_closed`, `active_days`,
  `consecutive_days` (longest run of active days inside the period) and `repos`. A quest without a `goal` is
  not drawn.
- Prerequisites gate only quests that are not rotated (story quests). The daily and weekly boards ignore them.
- Period keys: daily is the local date (`2026-12-05`), weekly is the ISO week of the local date (`2026-W49`).
- Three daily and three weekly quests are drawn from the eligible pool by a PRNG seeded with the FNV-1a hash of
  `quests:<period key>`, so everyone sees the same board for a period.
- Progress counts activity inside the period only, so it resets with the period. Claiming is manual and
  writes `quest:<quest id>:<period key>`; a second claim is a `CQ_STATE_CONFLICT` and grants nothing.
- Quest XP is the content `xp_reward` as is, with no streak multiplier.

*Rationale:* PRD sections 8.8 and 9.8; quest content had no machine-readable goal. *Impact:* #37.

### D12. Achievements

- Triggers count over all time: `commit` (commits), `pr_merged`, `pr_reviewed`, `issue_closed`,
  `streak_days` (`longestDays`) and `level_reached` (current level).
- They are evaluated after each sync and after claims and equips. An unlock is written once (`ach:<id>`),
  with its XP and item reward under the ids in D4, so a repeated sync unlocks nothing new.
- Achievement XP is the content `xp_reward` as is, with no streak multiplier. Content may mark an achievement
  `hidden`; it shows as "???" until unlocked.

*Impact:* #31.

### D13. Exit codes

Two exit-code tables exist: the one in `src/shared/errors.js` (#36) and the proposed terminal-UX table in PRD
section 13 (decision D1 there). **Decision:** the `CQ_*` error code is the contract, and the PRD section 13
proposed table is adopted for process exit codes once both developers sign off on it. Until then
`EXIT_CODES` in `src/shared/errors.js` stays authoritative, and no document may invent a code outside
`ErrorCode`.

*Rationale:* scripts read the exit code, so there must be one table; the error code is stable either way.
*Impact:* #36 (update `EXIT_CODES` in the same PR as the sign-off), CLI docs.

## Approval

Rule and contract code that depends on a decision here waits for both approvals.

- [ ] Person A (engine and rules)
- [ ] Person B (CLI and contracts)

## Follow-ups

- Give every item in `data/items/` a `slot` (D7) and every quest a `goal` (D11). #37 and #40 add the schema
  fields and fill them for current content.
- Update `EXIT_CODES` when D13 is signed off.
