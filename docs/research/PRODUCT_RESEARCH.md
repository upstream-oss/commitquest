# CommitQuest — Product & Game Mechanics Research

> Phase 2 deliverable. Separates **verified external facts** (with links) from **proposals** (labelled PROPOSAL).
> This document is the basis for the canonical rules in `docs/PRD.md`.

---

## 1. Purpose and method

We are designing **a zero-input developer RPG**: the player writes code on GitHub; CommitQuest converts real activity into a persistent character. The goal is not "a stats dashboard with RPG words" — it is a game loop that is *legible, fair, fun, and honest about its data*.

Research inputs:

- Existing product behaviour (GitHub contribution graph, `gh`, `gh-dash`, lazygit, Charm tools, Duolingo, Habitica, Strava, Codewars, MMOs/MUDs).
- Behavioural research on habit formation, motivation, streaks, and variable rewards.
- The verified limits of the GitHub API (see `REPOSITORY_AUDIT.md §5.4`).

**Hard constraints discovered in Phase 1:**

1. Public events cover **~30 days / ≤300 events**; GraphQL contributions cover **≤1 year per query**. There is **no free lifetime history**.
2. CI/check status is **not** in the events feed. CI buffs/curse are post-v1 and require authenticated Checks API calls.
3. Any repeated sync must be **idempotent**; XP is awarded from an append-only ledger, never recomputed with current state.

---

## 2. What makes a game loop work (research synthesis)

| Principle | Source idea | Implication for CommitQuest |
|---|---|---|
| **Autonomy / competence / relatedness** | Self-Determination Theory (Deci & Ryan) | Players must feel their real work is *recognized*, they are getting *better*, and (later) can compare/share. Do not punish busy or slow weeks. |
| **Trigger → Action → Variable reward → Investment** | Hooked model (Eyal) | The "trigger" is `commitquest` itself / a daily summary. The "action" is opening the app. Reward = new XP/encounter. Investment = the persistent character. |
| **Variable rewards** | Octalysis (Chou), behavioural psych | Loot and monster selection should vary, but **combat outcomes must be seed-deterministic** so they are explainable and testable. Randomness in *presentation/loot*, determinism in *resolution*. |
| **Endowed progress** | Goal-gradient effect | First run should show a character that already exists (a "level 1 adventurer" with a clear next step), not an empty void. Backfill a short recent window to avoid an empty sheet. |
| **Loss aversion & streaks** | Duolingo/Strava research | Streaks motivate, but harsh resets cause churn. Use a **grace day** (today empty but yesterday active keeps streak) and never delete progress on a break — only the multiplier relaxes. |
| **Overjustification risk** | Motivation research | Rewarding commit *volume* can crowd out intrinsic motivation and encourage spam. Weight **meaningful** events (merged PRs, reviews, issue closures) over raw commit count. |
| **Goodhart's law** | Measurement theory | "When a measure becomes a target, it ceases to be a good measure." Add caps, diminishing returns, and dedupe by SHA/ID. |
| **Fairness / legibility** | Game UX | Every reward/outcome must be explainable in one screen ("why did I get 47 XP?"). Add `--explain`/`battle show` breakdowns. |

**PROPOSAL — core motivational stance:** CommitQuest is a **mirror, not a treadmill**. It should make a normal week of engineering feel like progress. It must never make a developer feel bad for taking a weekend off.

---

## 3. The intended experience

### 3.1 First run (target: < 90 seconds to a character sheet)

1. `npm i -g commitquest` (or `npx commitquest`).
2. `commitquest` → a short, skippable intro (3 panels max).
3. Auth choice: use `GITHUB_TOKEN` if present → else offer `gh auth token` if `gh` exists → else paste a token (hidden input) → **or** continue in **offline/demo mode**.
4. Choose username (auto-detected from token when possible).
5. Choose **scope**: public only (default) or include private; choose **backfill window** (default 90 days, max 1 year).
6. Show a **sync progress** screen with honest coverage ("Public events; last 30 days detailed; 90-day aggregate").
7. Reveal: class detection, base stats, first quests, first achievement ("First Blood"), and a **single next action** ("Run `commitquest sync` tomorrow" / "Your next merged PR is a boss fight").

**Acceptance:** a brand-new account sees a valid character sheet and at least one quest; an offline/demo user can explore the whole UI without a token.

### 3.2 Returning user (daily)

`commitquest` with no args shows the **dashboard** (interactive in a TTY; plain summary otherwise):

- Streak + today's status.
- XP bar and level.
- Any **new** events since last sync (sync happens automatically if stale, with a progress indicator; never blocks the UI without feedback).
- Active buffs, equipped items, last battle, next quest.
- One-line "what to do next" hint.

### 3.3 Weekly / long-term

- **Weekly recap** (`commitquest status --week`): XP earned, battles won, quests completed, repos touched.
- **Milestones**: level-ups, class evolution, rare loot, achievement unlocks.
- **Seasons** (PROPOSAL): optional 90-day arcs with a theme and cosmetic rewards; progression persists but seasonal quests rotate. This solves the "infinite history" gap honestly.

### 3.4 Avoiding repetition

- Rotate daily/weekly quests from a content pool.
- Monster pool per tier + seeded selection.
- Rare "named" encounters tied to PR characteristics (e.g., huge PR → Boss).
- Class evolution events.
- Weekly recap narrative ("You touched 4 repos and reviewed 6 PRs").
- No grind loop: the *player* does not repeat actions; the real work drives variety.

---

## 4. Mechanics research and recommendations

All numeric rules below are **PROPOSALS** chosen for consistency and anti-inflation. The canonical, testable version lives in `docs/PRD.md §9` and must be the only source of truth in code.

### 4.1 Event weighting (what counts)

| GitHub activity | Event signal | Base XP (proposal) | Why |
|---|---|---|---|
| Commit pushed | `PushEvent` (distinct SHAs) | 5 (+ up to 5 substance) | Abundant, easy to spam → low base, cap daily. |
| Pull request opened | `PullRequestEvent action=opened` | 10 | Effort, but not yet merged. |
| Pull request merged | `PullRequestEvent action=closed & merged` | 50 | High-value, gated by review/CI. |
| PR review submitted | `PullRequestReviewEvent` | 25 | High-value collaboration; core to "INT". |
| Issue opened | `IssuesEvent action=opened` | 10 | Starts a quest. |
| Issue closed | `IssuesEvent action=closed` | 20 | Completes work. |

**Meaningful-work weighting (PROPOSAL):**

- Commit XP = `5 + substanceBonus`, where `substanceBonus ∈ [0,5]` from: non-merge commit (+1), touches tests (+1), touches >1 file (+1), linked to a merged PR (+2). **Cap commit XP at 10/commit.**
- **Daily commit XP soft cap:** first 20 commits/day at 100%, next 30 at 50%, beyond at 10%; hard cap 200 XP/day from commits. (Configurable in config with safe defaults.)
- **Dedupe:** by commit SHA (REST), by event ID, by PR/issue/review node ID. Merge events counted once.
- **No XP for** bot accounts, self-approvals, or re-opened/re-closed duplicates (dedupe keys include action + object ID).

> Rationale: PRs, reviews, and closures are harder to fake and better proxies for "meaningful engineering". A developer cannot reach a high level by pushing 500 one-line commits.

### 4.2 Levels

- **Canonical formula (resolved; see `PRD.md §9.1`):** `totalXpForLevel(L) = round(100 · (L−1)^1.5)`; level 1 starts at 0; a player is at level `L` when `totalXp ≥ totalXpForLevel(L)`; level is the max `L` satisfying the threshold, capped at 99.
- Table: L2 = 100, L3 = 283, L5 = 800, L10 = 2,700, L11 = 3,162, L20 = 8,282, L50 = 34,300, L99 = 97,015. (An earlier draft used `100·L^1.5` with a special-cased L1, which made the first level the longest; the shifted index fixes that. The old `L2 = 283` value is now `L3`.)
- **No level loss.** XP is monotonic.

**Anti-inflation check:** with the base table, a typical active developer (20 commits, 3 merged PRs, 5 reviews, 2 issues per week ≈ 10–15k XP/year) reaches roughly level 25–35 after a year of honest activity — not level 50+. Boss/quest rewards are tuned to add <20% on top.

### 4.3 Character stats

Base stats are **derived, bounded, and monotonic** (PROPOSAL):

| Stat | Meaning | Formula (integer, capped 1–99) |
|---|---|---|
| STR | Commit throughput / building | `clamp(round(20·log10(1+weightedCommits)), 1, 99)` |
| INT | Reviews / analysis | `clamp(round(25·log10(1+reviewsGiven)), 1, 99)` |
| DEX | Streak discipline | `clamp(round(30·log10(1+longestStreakDays)), 1, 99)` |
| CON | Repo diversity / endurance | `clamp(round(30·log10(1+distinctRepos)), 1, 99)` |

- **Effective stat** = base + class bonus + equipped item bonuses + active buffs (cap 120).
- Display shows base and bonus separately. Formulas must be printed by `commitquest stats --explain`.
- Stats are computed from the ledger (season scope), so they do not jump when the clock changes.

### 4.4 Character classes

**PROPOSAL (single algorithm):**

1. From commits with file metadata (REST pushes), count touched files by extension/path.
2. Score each class = Σ(weight of matching file) / total files touched, using `data/classes/*.file_patterns`.
3. Pick the highest score if it exceeds the runner-up by ≥20%; otherwise assign **Full Stack Ranger** (balanced fallback).
4. If there is insufficient file data (< 10 files in the backfill), derive a provisional class from the dominant base stat; mark it "provisional".
5. Re-evaluate at most once per 30 days; store `classHistory`; announce evolution. Never lose progression on change.

This reconciles README (file-based) and GAME_DESIGN (patterns) into one rule. `primary_stat` is a class trait used for combat flavor and minor bonuses, not the detector itself.

### 4.5 Streaks, buffs, debuffs

- **Streak day:** a day with ≥1 qualifying **commit** (DEFAULT) or any qualifying activity (config `streakActivity: commits|any`). Computed in the user's configured IANA timezone (default: system timezone; UTC fallback). This matters — a 23:30 commit should count locally.
- **Grace:** current streak remains if today is empty but yesterday is active (matches PR #24 behaviour).
- **Multiplier tiers:** 1–2 → 1.0×; 3–6 → 1.25×; 7–13 → 1.5×; 14–29 → 2.0×; 30+ → 3.0×.
- **Apply at event time**, based on the streak ending on that event's local date. Store `multiplier` in the award.
- **"Focused" is a label, not an extra bonus** (fixes the double-count bug).
- **Buffs (PROPOSAL):**

| Buff | Trigger | Effect | Duration | Scope |
|---|---|---|---|---|
| Focused (label) | streak ≥7 | (already in multiplier) | while streak active | display only |
| Guardian | you submit a review | +10 INT (combat) | 24h | stat, combat |
| Night Owl | commit on weekend | +5 DEX (combat) | 24h | stat, combat |
| Momentum | 3 days of any activity | +10% quest XP | 48h | quest XP |
| Cursed / Shield | CI failing/passing | deferred | post-v1 | requires Checks API |

- Buffs stack **additively** by scope, capped; each buff has `id`, `sourceEventId`, `startsAt`, `expiresAt`, `effects[]`. Expiry is deterministic and timezone-aware. Re-sync never re-applies an expired buff.

### 4.6 Quests

**PROPOSAL — three quest types:**

| Type | Example | Reset | Reward |
|---|---|---|---|
| Daily | "Push 1 commit", "Review 1 PR", "Close 1 issue" | local day | small XP (10–25) |
| Weekly | "Merge 3 PRs", "Review 5 PRs", "5-day streak", "Contribute to 3 repos" | ISO week | medium XP (50–150) + loot chance |
| Story | Opened issue → "Quest accepted"; closed → "Quest complete" | per issue | XP on completion |

- Quests are **derived** from the ledger; only **claims** are persisted, with a period key (`daily:2026-12-05:review-1`) so they cannot be re-claimed.
- Story quests keyed by issue node ID; closing an issue you opened completes it. Closing someone else's issue counts as a smaller "Assist" quest.
- Quest XP flows through the same ledger (`source: "quest"`), so totals stay consistent.
- **No quest is mandatory**; missing a day/week does not penalize.

### 4.7 Achievements

- One-time milestones evaluated from aggregates (commit count, merged PRs, reviews, streak, repos, level, class, battles won, items owned).
- Persisted as `achievement_unlocks` keyed by `achievementId`; cannot be farmed or re-awarded.
- Extend the existing `trigger` model to `criteria: { metric, operator, threshold, filters? }`.
- Reward XP and/or item; validate references at content-load time.
- Examples: First Blood (1 commit), Reviewer (10 reviews), Polyglot (5 languages), Streak Master (30 days), Boss Slayer (10 boss wins), Completionist (all easy monsters).

### 4.8 Combat (merged PRs)

**PROPOSAL — deterministic, explainable, fair:**

1. **Trigger:** one battle per merged PR (dedupe by PR node ID / merge event ID).
2. **Challenge score (0–100)** from *observable* PR properties:
   - lines changed (additions+deletions), files changed, directories touched, languages touched, tests changed (yes/no), review count (if available), repo "weight" (stars/age, optional).
   - Map to tier: Easy / Medium / Hard / Boss (thresholds in PRD, calibrated, e.g., 1–50 → Easy … 501+ → Boss, plus complexity modifiers).
3. **Monster selection:** deterministic from the tier's content pool, sorted by `id`, indexed by `hash(prId)`. Replays always pick the same monster.
4. **Player combat stats:** `maxHp = 50 + CON·5 + level·10`; `atk = STR + weapon`; `def = floor(CON/3) + armor`; `crit = DEX` (chance capped).
5. **Monster scaling:** base stats from `data/monsters/*`; apply a **level-relative scale** `1 + 0.05·(playerLevel − monsterTierLevel)` capped ±50%, so fights stay meaningful without invalidating content.
6. **Round resolution:** seeded PRNG (`mulberry32(hash(prId))`); alternate attacks; `damage = max(1, atk − floor(def/2) + roll)`; crit multiplies; cap 30 rounds; timeout = loss.
7. **Outcome:** win → `combatXp = round(monster.xp_reward · tierMultiplier · streakMultiplierAtMerge)` (capped), loot roll (seeded, `drop_chance`); loss → no combat XP/loot, **but the base merged-PR XP is still awarded** (no punishment; matches README "no penalty"). Boss wins grant a first-clear bonus once.
8. **Battle record:** store `{ id, prId, seed, challenge, monsterId, rounds[], won, xpEarned, itemDropped, startedAt }`; `commitquest battles show <id>` explains every input and roll. Replays are exact.
9. **Calibration targets (testable):** at the recommended level for a tier, win rate 65–85% (Easy), 55–75% (Medium), 45–65% (Hard), 35–55% (Boss). Verified by simulation tests over many seeds.

### 4.9 Inventory, equipment, loot

- **Rarity:** common → uncommon → rare → epic → legendary (color-coded + text tag).
- **Slots (PROPOSAL):** `weapon`, `offhand`, `head`, `body`, `trinket` (5 slots; preserves the "equip up to 5 items" idea).
- **Item model extension (backward compatible):** `id`/`slug`, `slot`, `effects[]` (`stat`, `xpMultiplier`, `combat`), `unique`, `dropWeight`, plus existing `stat_bonus`/flavor.
- **Acquisition:** combat drops (seeded), achievement rewards, quest rewards. No shop in v1 (avoid economy complexity).
- **Duplicates:** owning a duplicate is prevented by `unique` (default true); if duplicate drops, show a "shard" flavor line but no power creep (v2 can add crafting).
- **Effects:** only enumerated effect types are applied; unknown effects are display-only. Bounded XP multipliers (cap +25%) to prevent runaway.
- **Equip/unequip:** atomic state update; slot conflicts replaced with confirmation; inventory and equipment are part of the snapshot.

### 4.10 Progression consistency (the "one game model" rule)

Every reward is an **award row** in the same ledger:

```
{ awardId, activityId, kind, baseXp, multiplierAtAward, awardedXp, occurredAt, meta }
```

Character state is a **pure fold** over awards + content + unlocks. The CLI never computes game rules; it renders the fold's output. This single rule prevents the most likely two-person divergence (UI-side math).

---

## 5. Product differentiation

**What makes CommitQuest worth installing:**

1. **Zero-input, honest mirror.** No button-mashing. The game reflects work you already do, and it is explicit about coverage ("public, 90-day window") rather than faking lifetime totals.
2. **Explainable determinism.** Same PR → same battle, same loot, every time. `--explain` shows the math. Most gamified tools are opaque; this one is auditable.
3. **Terminal-native identity.** A real character sheet, battle log, inventory and quest board in the terminal — not a web dashboard in disguise.
4. **Anti-farming by design.** Weighted meaningful activity and caps make "500 empty commits" a bad strategy.
5. **Local-first privacy.** Token in OS keychain, data on disk, no telemetry; private activity opt-in.
6. **Content as JSON.** Contributors add monsters/items/quests/classes without touching engine code — preserves the repo's original community strength.

**Positioning:** "GitHub Wrapped × a terminal RPG × an honest progress journal." Not a leaderboard, not a productivity metric, not a replacement for `gh`.

---

## 6. Feature prioritization

### Essential (CLI v1 must ship)

- `init`/onboarding, auth, GitHub sync (REST + GraphQL backfill), dedupe + ledger, persistence.
- Character sheet/dashboard, levels, XP, base stats, streak, class detection.
- `profile`, `status`, `sync`, `stats`, `config`, `doctor`, `help`.
- Non-interactive `--json`/`--plain`, color/unicode fallbacks, errors with recovery.
- Tests, migrations, docs.

### Important gameplay (v1.0–v1.1)

- Deterministic combat + battle history, monsters, loot.
- Inventory/equipment.
- Achievements + daily/weekly/story quests.
- Buffs (streak/Guardian/Night Owl).

### Nice-to-have (v1.x)

- Weekly recap, animated battle, class evolution events, rare named encounters.
- Season themes/cosmetics.
- Bash/zsh/fish completion.
- `commitquest battle replay`.

### Future (documented, not built)

- Web dashboard, public leaderboard, guilds/teams, VS Code extension, OAuth device flow, CI buffs via Checks API, social sharing, crafting/trading.

---

## 7. Risks and ethics

| Risk | Mitigation |
|---|---|
| Rewarding spam | SHA dedupe, substance weighting, daily caps. |
| Inflated lifetime XP | Seasons + bounded backfill + event-time awards. |
| Opaque outcomes | Seeded determinism + explanation screens. |
| Privacy leak | Local-only, keychain, redaction, opt-in private, `doctor --redact`. |
| Churn on streak break | Grace day, no progress loss, optional "streak freeze" as a quest reward (v1.x). |
| Contributor chaos | Contract freeze, CODEOWNERS, one-owner-per-file. |
| API limits/outages | ETag caching, backoff, offline mode, clear recovery. |

---

## 8. Open research questions

1. Exact fine-grained token scopes for private contribution counts (verify in P0 spike).
2. Whether `PullRequestEvent` reliably carries `additions/deletions`; fallback = fetch PR detail.
3. Optimal backfill default (90 days vs 1 year) for fun vs API cost.
4. Whether streaks should require commits or any contribution (user test).
5. Reward tuning after 2 weeks of dogfooding (target: level 5 in ~2–3 weeks of normal activity).
6. Screen-reader experience for Ink vs plain mode.

---

## 9. References

**GitHub**
- REST events endpoints (300 events / 30 days, per_page max 100, ETag/X-Poll-Interval): https://docs.github.com/en/rest/activity/events
- Retention change 90→30 days: https://github.blog/changelog/2024-11-08-upcoming-changes-to-data-retention-for-events-api-atom-feed-timeline-and-dashboard-feed-features/
- Rate limits: https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
- GraphQL ContributionsCollection: https://docs.github.com/en/graphql/reference/objects#contributionscollection
- GraphQL Users/contributions (1-year window, read:user for private): https://docs.github.com/en/graphql/reference/users
- Pagination: https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api
- Checks API: https://docs.github.com/en/rest/checks

**Motivation / gamification**
- Self-Determination Theory: https://selfdeterminationtheory.org/
- Hooked model (Nir Eyal): https://www.nirandfar.com/hooked/
- Octalysis framework (Yu-kai Chou): https://yukaichou.com/gamification-analysis/
- Goal-gradient / endowed progress (Kivetz et al., 2006): https://doi.org/10.1287/mksc.1050.0153
- Goodhart's law overview: https://en.wikipedia.org/wiki/Goodhart%27s_law
- Duolingo streak design write-up: https://blog.duolingo.com/how-duolingo-streak-builds-habit/

**Comparable products** (details in `COMPETITOR_ANALYSIS.md`)
- GitHub contribution graph: https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-github-profile/managing-contribution-settings-on-your-profile/viewing-contributions-on-your-profile
- `gh` CLI: https://cli.github.com/
- `gh-dash`: https://github.com/dlvhdr/gh-dash
- lazygit: https://github.com/jesseduffield/lazygit
- Charm: https://charm.sh/
- Habitica: https://habitica.com/
- Codewars: https://www.codewars.com/
- Strava: https://www.strava.com/
