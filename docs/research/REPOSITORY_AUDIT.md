# CommitQuest — Repository Audit

> Phase 1 deliverable. This audit is based on **actual source inspection**, not the README's claims.
> If the README and the code disagree, the code wins.

- **Audit date:** 2026-12-05
- **Local checkout:** `C:\Users\Shreya\commitquest` (fork `ssz2605/commitquest`), HEAD `174a4c4`
- **Canonical upstream:** `upstream-oss/commitquest`, `main` = `565418f` (2026-11-04)
- **Node used for test run:** `v24.21.0`, npm `11.19.0`
- **Method:** read every tracked file; ran `npm test`; inspected git log/status/remotes; queried the public GitHub API for upstream tree, commits, issues and pull requests; read the open XP-engine PR branch (`Aneesh-0108/commitquest@b304f60`).

---

## 0. Executive summary (read this first)

CommitQuest today is **a content/specification scaffold, not an application**.

| Claim in README | Reality |
|---|---|
| "When the CLI is built, running `commitquest` will print…" | `src/index.js` prints a 5-line "Coming Soon" banner and exits. |
| "A validation pipeline that keeps [content] honest" | `npm test` runs a **hand-written** validator over 4 JSON categories. It does not use the JSON Schema files, and it does no cross-file checks. |
| "The game watches your GitHub" | Upstream has a thin REST event fetcher (`src/github.js`). It is not wired to any CLI. **The local fork does not even contain it.** |
| "CI fails → Cursed. Stats drop." | Public GitHub Events do **not** expose CI/check status. Not implementable from the chosen data source. |
| "7+ day streak → 1.5x" **and** "Focused (+50% XP)" | Both are described for the same condition = **double-counted multiplier design bug**. |
| Node.js 18+ | Node 18 is end-of-life. CI uses Node 20; local dev uses Node 24. No `engines` field. |
| Contributor "linter" | `CONTRIBUTING.md` says "we use a linter"; **no ESLint/Prettier/EditorConfig exists**. |

**Working code inventory is tiny:** 1 placeholder entry point (`src/index.js`, 8 lines) + 1 validator script (98 lines) + 4 hand-written schema validators. No engine, no persistence, no CLI, no auth flow, no tests.

**Upstream is ahead of this fork by 6 commits** and added `src/github.js` plus three content files. The fork must be synced before work begins (see §3).

**Most important product/architecture findings:**

1. The game rules are **internally inconsistent** (level table, double streak buff, class assignment described two different ways, combat formula under-specified).
2. The chosen data source (public events) **cannot support several promised features** (lifetime totals, private activity without a token, CI status).
3. The open XP PR (#24) is the closest thing to an engine, but its design **retroactively applies the *current* streak multiplier to every historical event**, which makes XP unstable/inflatable. It must be redesigned around an append-only ledger.
4. There is **no persistence and no event deduplication across syncs**. Re-running any current computation would double-award.
5. The repository's actual strength is a clean **content-as-JSON** seed + a friendly onboarding/contribution story. That should be preserved.

**Verdict:** treat this as a **greenfield application built on a small, reusable content layer**. Do not assume any engine functionality exists.

---

## 1. What was inspected

Tracked files (local fork, excluding `.git`):

```
.github/PULL_REQUEST_TEMPLATE.md
.github/ISSUE_TEMPLATE/{bug-report,feature-request,new-game-entity}.md
.github/workflows/validate.yml
.gitignore
CODE_OF_CONDUCT.md
CONTRIBUTING.md
LICENSE
README.md                      (254 lines)
package.json                   (20 lines)
data/achievements/first-blood.json
data/classes/backend-mage.json
data/items/debuggers-lens.json
data/monsters/null-pointer-phantom.json
data/schemas/{achievement,class,item,monster}.schema.json
docs/GAME_DESIGN.md            (149 lines)
scripts/validate.js            (98 lines)
src/index.js                   (8 lines)
```

Upstream-only files (present on `upstream-oss/commitquest@main`, **not** in the local fork):

```
src/github.js
data/achievements/streak-master.json
data/classes/frontend-knight.json
data/items/coffee-of-infinite-focus.json
```

Open PR #24 branch (`Aneesh-0108@b304f60`, **not merged**) adds:

```
src/activity.js, src/xp.js, src/contributions.js, src/graphql.js
tests/xp.test.js, tests/graphql.test.js
package.json test script: "node scripts/validate.js && node --test"
.github/workflows/validate.yml (runs tests)
```

---

## 2. Verified test run

Command and result on the local fork:

```
> commitquest@0.1.0 test
> node scripts/validate.js

  OK  data\monsters\null-pointer-phantom.json
  OK  data\items\debuggers-lens.json
  OK  data\achievements\first-blood.json
  OK  data\classes\backend-mage.json

All data files valid.
exit code: 0
```

**Interpretation:** "tests pass" means **4 JSON files match 4 hand-written validators**. There are **zero unit tests, zero integration tests, zero CLI tests**. `npm install` is a no-op (no dependencies, no `node_modules`). CI only triggers when `data/**` changes (`.github/workflows/validate.yml:3-8`), so a broken `src/` change is never exercised.

---

## 3. Repository/state findings

### 3.1 Local fork is stale

```
local HEAD : 174a4c4  Rewrite README as a game-style narrative (2026-10-24)
upstream   : 565418f  Merge PR #23 (2026-11-04)
gap        : 6 commits, including merged PR #21 (src/github.js) and 3 content files
```

The local working tree has **no** `src/github.js`. Any audit or plan based only on the local checkout would falsely report the fetcher as MISSING. It is **PARTIAL upstream**.

**Recommended action:** before implementation, fast-forward the fork from upstream (or re-clone from upstream) so both developers start from `565418f` or later. Do not build on `174a4c4`.

### 3.2 Upstream moved quickly and messily

- 14 PRs total: 6 closed-without-merge, 2 open content PRs that **duplicate still-open issues** (#25 vs #1, #26 vs #6), 1 large open engine PR (#24).
- Multiple closed PRs targeted the same issue (#13/#25 Merge Conflict Dragon; #18/#23 Frontend Knight; #19/#16 Streak Master; #17/#3 Infinite Loop Hydra; #20/#26 DevOps Paladin).
- Content/identity is keyed by **filename/display name**, with no stable IDs.

**Risk for a two-person build:** uncoordinated contributors will keep producing duplicate/conflicting work. The plan must add `CODEOWNERS`, a contract-freeze gate, and one-owner-per-file rules (see `TWO_PERSON_WORK_SPLIT.md`).

---

## 4. Component inventory & classification

Classification key: **COMPLETE** (implemented + verified), **PARTIAL**, **BROKEN**, **MISSING**, **NEEDS_REFACTOR**.

| Area | File / symbol | What it does | Tests? | Used? | Class | Evidence / notes | Recommended action |
|---|---|---|---|---|---|---|---|
| Entry point | `src/index.js` | Prints "Coming Soon" banner | no | bin only | **PARTIAL** (scaffold) | 8 lines, no arg parsing | Replace with real CLI entry that dispatches to command modules |
| CLI parser | — | none | — | — | **MISSING** | no commander/yargs/oclif | Add Commander dispatch layer (Person B) |
| GitHub REST events | `src/github.js` (upstream) | `fetchEvents(username)` pages `/users/:u/events/public` | no | no (unwired) | **PARTIAL → NEEDS_REFACTOR** | `PER_PAGE=30`, `MAX_PAGES=10`, default 3 pages; Date objects leaked; no retry/ETag/timeout; discards file paths | Move into `src/ingest/`, add Octokit/throttle/retry, ETag, `X-Poll-Interval`, timeouts, payload detail |
| GitHub GraphQL | `src/graphql.js` (PR #24) | 1-year contribution window, cursors, scrubs token | open-PR tests | no | **PARTIAL (unmerged)** | Good direction; 4 connection types; 1-year window enforced | Adopt after review; split into ingest adapter; add private-scope handling |
| Activity normalization | `src/activity.js` (PR #24) | Maps REST events → normalized records | open-PR tests | no | **PARTIAL (unmerged)** | Dedupes within one batch only; no durable id | Keep shape, add durable ledger + commit SHA + repo/file metadata |
| Contributions normalization | `src/contributions.js` (PR #24) | Maps GraphQL contributions → records | open-PR tests | no | **PARTIAL (unmerged)** | Only opened PR/issue/review; no merged/closed; no file paths | Extend kinds; treat as aggregate/backfill source |
| XP engine | `src/xp.js` (PR #24) | Base XP, streak, level, breakdown | 18 tests (claimed) | no | **PARTIAL (unmerged) + design flaw** | Applies **current streak multiplier to all history**; `levelForXP` otherwise matches formula | Rewrite as event-time awards into append-only ledger; keep base table |
| Character/stats/class | — | none | — | — | **MISSING** | only formulas in `GAME_DESIGN.md` | Build pure domain module |
| Streaks/buffs | — | none (streak only inside XP PR) | — | — | **MISSING** | no buff engine/expiry | Build with timezone-aware date logic |
| Combat | — | none | — | — | **MISSING** | issue #11 open | Build deterministic seeded engine |
| Quests | — | none | — | — | **MISSING** | no quest schema/data | Add schema + engine + content |
| Achievements engine | — | none | — | — | **MISSING** | only JSON schema/data | Build evaluator + one-time unlock ledger |
| Inventory/equipment | — | none | — | — | **MISSING** | item schema has no slots/id | Extend schema, build engine |
| Persistence | — | none | — | — | **MISSING** | no state file, no dirs | Append-only ledger + atomic snapshot + lock |
| Auth | — | `GITHUB_TOKEN` read in github.js | no | no | **PARTIAL** | env only; no login/logout/store/validate | Add auth service + keychain + doctor |
| Config | — | none | — | — | **MISSING** | no config file/loader | Add typed config + `config` command |
| Content loader | — | none | — | — | **MISSING** | validator reads files directly | Add registry loader used by engine |
| Data validator | `scripts/validate.js` | Hand-written per-category checks | itself | npm test | **NEEDS_REFACTOR** | Duplicates schemas; no Ajv; no cross-refs; no IDs/slugs; no uniqueness | Use Ajv against `data/schemas/*` + semantic checks |
| Monster schema/data | `data/monsters/*`, schema | monster stats/drop | validator | no | **PARTIAL** | `drop` not cross-checked against items | Add `id/slug`, cross-file validation |
| Item schema/data | `data/items/*`, schema | stat bonus | validator | no | **PARTIAL** | no `id`, `slot`, `effects[]`; `effect` is free text | Extend schema backward-compatibly |
| Achievement schema/data | `data/achievements/*`, schema | trigger+rereward | validator | no | **PARTIAL** | trigger enum too narrow; `item_reward` not cross-checked | Extend criteria + validate refs |
| Class schema/data | `data/classes/*`, schema | class bonuses/patterns | validator | no | **PARTIAL** | no `id`; class-assignment rule ambiguous | Add `id`, clarify detection |
| Game design doc | `docs/GAME_DESIGN.md` | rules proposal | — | humans | **PARTIAL/BROKEN** | level table inconsistent; double multiplier; vague combat | Supersede with canonical rules in `PRD.md` |
| README | `README.md` | narrative + setup | — | humans | **PARTIAL** | stale claims, "four data files", Node 18, mojibake upstream | Rewrite after v0.1 ships; keep narrative tone |
| CI | `.github/workflows/validate.yml` | runs `npm test` on `data/**` | — | CI | **NEEDS_REFACTOR** | ignores `src/**`, single OS, Node 20 only | Matrix OS/Node, run tests+lint on all paths |
| Lint/format | — | none | — | — | **MISSING** | CONTRIBUTING claims a linter | Add ESLint flat config + Prettier |
| Tests | — | validation only | — | — | **MISSING** | no `tests/` in local/upstream | Add `node:test` suites (PR #24 has some, unmerged) |
| Packaging | `package.json` | bin/scripts | — | npm | **PARTIAL** | no `engines`, no `files`, no deps, no lockfile (local) | Add engines/files, lockfile, publish config |
| Issue/PR templates | `.github/**` | contribution guide | — | GitHub | **COMPLETE** | usable | Add `CODEOWNERS`, security/ADR templates |
| COC/LICENSE | `CODE_OF_CONDUCT.md`, `LICENSE` | governance | — | GitHub | **COMPLETE** | MIT; Covenant 2.1 | Keep |

---

## 5. Detailed findings (bugs, inconsistencies, unsupported claims)

### 5.1 Level table is inconsistent with the stated formula

`docs/GAME_DESIGN.md:44` says `XP needed for level N = 100 * N^1.5`, and the table at `:46-53` lists:

| Level | Table | `100*N^1.5` |
|---|---|---|
| 1 | 0 | 100 |
| 2 | **100** | **283** |
| 5 | 1,118 | 1,118 |
| 10 | 3,162 | 3,162 |
| 20 | 8,944 | 8,944 |
| 50 | 35,355 | 35,355 |

Only level 2 is wrong; level 1 is a special case. The open PR's `levelForXP()` (`src/xp.js`) implements `100*(level+1)^1.5`, which is equivalent to **threshold(L) = 100·L^1.5** and therefore **matches L5/L10/L20/L50 but yields level 2 at 283 XP**, contradicting the doc's 100.

**Resolution (canonical):** `totalXpForLevel(L) = round(100 · (L−1)^1.5)`, L1 = 0; L2 = 100, L3 = 283, L12 = 3,637. This shifts the index so per-level XP increases smoothly (the earlier `100·L^1.5` with a special-cased L1 made level 1 the longest). See `PRD.md §9.1`; historical awards are never rewritten.

### 5.2 Double-counted streak bonus

- `docs/GAME_DESIGN.md:28-34`: 7–13 day streak = **1.5× multiplier**.
- `docs/GAME_DESIGN.md:118`: 7+ day streak = **Focused +50% XP**.
- `README.md:45-50` repeats both ideas.

Applying both means 7-day streakers get ~2.25×. **Resolve:** the streak multiplier is the *single* XP modifier; "Focused" is only a **label** for the active tier, not an additional bonus. Document explicitly.

### 5.3 Retroactive streak multiplier (PR #24) inflates and destabilizes XP

`src/xp.js` (PR #24) computes **one** `streak` for "today", then multiplies **every historical record** by that multiplier. Consequences:

- A user's XP total changes depending on when they sync.
- A current 30-day streak retroactively triples years of history.
- Two users with identical activity get different totals based on sync timing.
- It defeats the event ledger idea and makes tests time-dependent.

**Required fix:** award XP **at event time**, using the streak as of each event date; store `baseXp`, `multiplier`, `awardedXp` immutably in the ledger. Never recompute historical awards with current state.

### 5.4 Promised features the data source cannot support

| Promise | Source reality |
|---|---|
| "CI fails → Cursed / CI passes → Shield" (`README.md:47-48`, `GAME_DESIGN.md:114-119`) | Public Events API has no check/CI status. Needs <b>Checks/Statuses API</b> with a token and per-PR calls. Post-v1, optional. |
| Lifetime XP/level for a veteran | REST events = last **30 days / 300 events** (GitHub docs; retention reduced from 90 days on 2025-01-30). GraphQL contributions = **max 1-year window** per query. |
| Private repo activity | Requires an auth token and appropriate scopes; public-only is the safe default. |
| "Issues become quests / closing completes" | `IssuesEvent` gives open/close but not a durable quest link; needs our own quest model + ledger. |

**Verification:** GitHub REST events docs ("up to 300 events… Only events created within the past 30 days…"), GitHub changelog 2024-11-08; GraphQL `contributionsCollection` (from/to defaults to one year; requests >1y error). See `PRODUCT_RESEARCH.md` references.

### 5.5 Combat spec is under-determined and non-reproducible

`GAME_DESIGN.md:84`: "attack = STR + random(1, level)". No defense, HP, rounds, monster scaling, seed, or explainability. `random()` makes tests and replays impossible.

**Required:** deterministic seeded PRNG keyed by PR/merge ID; explicit player/monster HP/ATK/DEF; round cap; explainable log; PR-size *and* complexity-based challenge score.

### 5.6 Stats/classes are described two different ways

- `README.md:53-62`: class from **file extensions**.
- `GAME_DESIGN.md:68-73`: class from **dominant stat** *and* coding patterns.
- `docs` also assign item/class **starting stat bonuses** while stats are "derived from activity".

**Resolve into one algorithm:** base stats derived from activity; class detected from file-path distribution of commits (with a balanced fallback); class/items/buffs contribute additive bonuses on top of base. See `PRD.md`.

### 5.7 Validator duplicates schemas and misses cross-file constraints

`scripts/validate.js:48-97` re-implements field checks by hand instead of using `data/schemas/*.schema.json`. Gaps observed:

- No `id`/`slug` requirement, no filename↔slug↔name uniqueness.
- Monster `drop` and achievement `item_reward` are **not** checked against `data/items/`.
- Class `stat_bonus` keys aren't validated against `str/int/dex/con` except shape.
- `item.stat_bonus` may be empty (schema doesn't require ≥1 key).
- No check that `drop_chance` is present when `drop` is present.
- No duplicate detection across files.

**Action:** adopt Ajv (JSON Schema) + a semantic validation pass + a content registry. Keep `npm test` green.

### 5.8 Fetcher issues (`src/github.js`, upstream)

- Uses `PER_PAGE = 30` (API max is 100) and caps at `MAX_PAGES = 10`; **defaults to 3 pages (~90 events)** while docs imply more.
- Converts `created_at` to `Date` inside the fetcher, then PR #24's normalizer expects `createdAt` — coupling and a mismatch surface.
- No `X-GitHub-Api-Version`, no ETag/`If-None-Match`, no `X-Poll-Interval`, no timeout/`AbortController`, no 5xx/network retry/backoff.
- Discards `PushEvent.payload.commits[].added/modified/removed` (needed for class detection) and commit SHAs (needed for dedupe).
- `PullRequestEvent` may not reliably carry `additions`/`deletions`; combat should fetch PR detail when needed.
- No URL username validation beyond `encodeURIComponent`.

### 5.9 Privacy/security gaps

- No token storage strategy, no redaction beyond one GraphQL error scrub, no `doctor` diagnostics.
- Logs could leak repo names; no “local-only / no telemetry” statement.
- `README` encourages `export GITHUB_TOKEN` but gives no scope guidance.

### 5.10 Docs/tooling hygiene

- README says "All four data files should pass"; upstream now has **seven**.
- README requires Node 18+; EOL. CI uses 20; local uses 24. No `engines`.
- Upstream README/GAME_DESIGN have **mojibake** box-drawing characters (encoding corruption); local copy is clean. Avoid reintroducing.
- `CONTRIBUTING.md` claims a linter that does not exist.
- No `package-lock.json` in local/upstream main (PR #24 adds one).
- No `.editorconfig`, no formatting standard enforced.

### 5.11 CI is too narrow

`.github/workflows/validate.yml`:

```yaml
on:
  push:    { branches: [main], paths: ['data/**'] }
  pull_request: { paths: ['data/**'] }
```

So changes to `src/`, `scripts/`, `package.json`, or workflows do **not** run tests. Fix: run on all paths, matrix `ubuntu/macos/windows`, Node `22`/`24`, add lint/typecheck/coverage gates.

---

## 6. GitHub issue & PR triage (upstream, as of inspection)

### 6.1 Open issues

| # | Title | Disposition in this plan |
|---|---|---|
| #24 | feat: implement XP calculation engine (PR) | **Adopt as reference, do not merge as-is.** Redesign streak award; split GraphQL into ingest; add ledger. |
| #12 | Decide: GitHub API authentication | **Decision made** in `TECHNOLOGY_DECISIONS.md` (token via env/keychain, optional `gh` provider; device flow later). |
| #11 | Build combat system | **Owned by Person A**, P2. Redesigned deterministic. |
| #10 | Build character sheet renderer | **Owned by Person B**, P1/P3. Consumes shared render model. |
| #9 | Build XP calculation engine | **Superseded by #24 + this plan**; becomes ledger-based XP. |
| #8 | GitHub event fetcher | **Closed/merged.** Refactor into `src/ingest`. |
| #7 | Add Streak Master achievement | Content; already in upstream `data/achievements/streak-master.json`. Close #7 as done. |
| #6 | Add DevOps Paladin class | Content; open PR #26 duplicates it. Consolidate to one PR. |
| #1,#2,#3 | Add monsters (Dragon, Serpent, Hydra) | Content; adopt as P2 content backlog. #25 duplicates #1. |

### 6.2 Open PRs

| # | Title | Disposition |
|---|---|---|
| #26 | Add class: DevOps Paladin | Duplicate of #6; merge one, close the other. |
| #25 | Add monster: Merge Conflict Dragon | Duplicate of #1; merge one, close the other. |
| #24 | XP engine | **Not mergeable as-is**; use `src/xp.js` base table + level math, replace streak logic; cherry-pick GraphQL/activity adapters after contract freeze. |

### 6.3 Closed-without-merge PRs

#13, #14, #17, #18, #19, #20 were closed (some superseded by later merges). This confirms the duplicate-work risk. Process fix: `CODEOWNERS`, "claim the issue" comment, and a maintainer merge checklist.

---

## 7. Reuse assessment for the CLI release

| Existing artifact | Reuse decision |
|---|---|
| `data/schemas/*.json` | **Reuse** as the canonical content contract; validate with Ajv. Extend additively (ids, slots, effects). |
| `data/{monsters,items,achievements,classes}` + upstream additions | **Reuse**; migrate to add `id`/`slug`; add missing content types (quests). |
| Hand-written validators | **Replace** with Ajv + semantic pass; keep `npm test` entry point. |
| `src/index.js` | **Replace** with a real Commander entry (keep shebang/bin). |
| `src/github.js` (upstream) | **Refactor** into `src/ingest/github/`; keep the rate-limit messaging idea. |
| PR #24 `src/xp.js` base table + level function | **Reuse** the XP table and `levelForXP`; **discard** the global streak multiplier. |
| PR #24 `src/graphql.js` / `contributions.js` | **Use as a starting point** for historical backfill; add merged/closed and private scope. |
| `docs/GAME_DESIGN.md` | **Supersede** with canonical rules in `PRD.md`; keep as historical proposal, mark status. |
| README narrative/tone | **Keep the voice**; correct claims after v0.1 ships. |
| GitHub templates | **Keep**, extend with `CODEOWNERS` and an ADR/contract template. |

---

## 8. Verified facts vs assumptions

**Verified (observed/executed):**
- Local HEAD `174a4c4`; upstream `main` `565418f`; 6-commit gap.
- `npm test` passes 4 content files; no other tests exist locally.
- `src/index.js` only prints a banner.
- Validators are hand-written and don't use JSON Schema.
- CI path filter is `data/**` only.
- No lint/format config; no `engines`; no lockfile locally.
- Open PR #24 code content (fetched from its head SHA) as described.
- GitHub REST events: 300 events / 30 days; per_page max 100 (docs).
- GraphQL contributions window ≤ 1 year (docs + error text).
- Ink is actively maintained and widely used for Node TUIs; blessed original is unmaintained (external sources).

**Assumptions (to validate during P0):**
- `PullRequestEvent` payload generally includes `pull_request.additions/deletions`; if not, we fetch PR detail. (Must be tested with fixtures.)
- Private-repo GraphQL contributions require `read:user`; fine-grained scopes to be confirmed in a spike.
- OS keychain library choice (`@napi-rs/keyring` vs `keytar`) works on Windows/macOS/Linux CI runners; confirm in P0 spike.
- Node 22+ is acceptable to target users (Node 18/20 EOL status).

---

## 9. Audit acceptance checklist

- [x] Every tracked file read and classified.
- [x] Test suite actually executed; result recorded.
- [x] Local vs upstream divergence identified and quantified.
- [x] Open issues/PRs fetched and triaged.
- [x] Existing functionality distinguished from README claims.
- [x] Bugs/inconsistencies listed with file/line evidence.
- [x] Reuse decisions made for the CLI.
- [x] Unsupported-by-data-source features flagged.
- [x] Assumptions separated from verified facts.
