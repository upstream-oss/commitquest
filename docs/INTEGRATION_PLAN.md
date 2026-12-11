# CommitQuest — Integration Plan

> Phase 5 deliverable. How the two workstreams, the current repo state, upstream changes, and real GitHub data come together safely.
> Assumes the contracts in `MODULE_CONTRACTS.md` and the timeline in `IMPLEMENTATION_ROADMAP.md`.

---

## 1. Starting conditions (verified)

| Fact | Impact | Action |
|---|---|---|
| Local `main` is **6 commits behind** `upstream-oss/commitquest` (`565418f`) | Upstream added `src/github.js`, 3 content files | Audit + adopt/drop before implementation |
| PR **#24** (Aneesh-0108) adds `src/activity.js`, `src/xp.js`, `src/contributions.js`, `src/graphql.js`, tests — **unmerged** | Overlaps our engine; don't merge as-is | Use as reference; coordinate; credit |
| `src/index.js` is an 8-line placeholder | CLI cutover needed | Replace in Week 0–1; keep a temporary fallback |
| `scripts/validate.js` is hand-written and duplicates schemas | Validation drift | Replace with Ajv in Week 0 |
| CI triggers only on `data/**` | Code PRs untested | Fix in Week 0 (B) |
| No deps, no lockfile, no unit tests | Foundation | Add npm scripts, lockfile, test harness |
| `gh` CLI absent on this machine | Auth fallback unavailable locally | Env/keychain path must work; document `gh` as optional |
| Open issues #12/#11/#10/#9 map to our modules | Contributors may duplicate | Comment with plan + link to contracts; close duplicates #25/#26 |

---

## 2. Integration principles

1. **`main` is always green and demoable** (`COMMITQUEST_ENGINE=fake`).
2. **Contracts before code.** The fake engine is the first integrated artifact.
3. **Integrate daily, not at the end.** Small PRs, cross-review, shared CI.
4. **Real data is opt-in and gated.** Fake/fixtures first; sandbox account for smoke; never in CI by default.
5. **Data is append-only.** Integrations must never require rewriting a player's journal.
6. **Ship behind commands/flags.** Incomplete work is hidden, not broken.

---

## 3. Phase 0 — Repo reconciliation (Week 0, Days 1–2)

### 3.1 Commit the blueprint, then merge upstream

1. Commit the docs (this plan + research/architecture/PRD) on `docs/blueprint`.
2. `git fetch upstream`
3. `git log --oneline main..upstream/main` → review the 6 commits.
4. Merge `upstream/main` into `main` with a **merge commit** (preserve history); resolve doc conflicts in favor of the blueprint.
5. Audit upstream files:

| Upstream file | Decision |
|---|---|
| `src/github.js` | **Reference only.** Do not wire directly; re-implement behind `ingest/github` adapter (ETag, pagination, errors). Keep temporarily under `reference/` or delete with a note. |
| `data/achievements/streak-master.json` | **Adopt** (validate + add `id`). |
| `data/classes/frontend-knight.json` | **Adopt** (validate + add `id`). |
| `data/items/coffee-of-infinite-focus.json` | **Adopt** (add `id`, `slot`). |

6. Run `npm test`; confirm content still validates after migration.
7. Tag the reconciliation commit `pre-implementation`.

### 3.2 PR #24 handling

- **Do not merge as-is** (its modules predate the contracts; overlapping responsibilities).
- Review its `graphql.js`/`contributions.js` for useful queries; port ideas into `ingest/github` with attribution.
- Comment on #24 with the plan, invite the author to adapt against `MODULE_CONTRACTS.md`, and credit them in release notes if any code is reused.
- If the author wants to continue, assign a scoped follow-up (e.g., "GraphQL contribution queries behind the adapter") with the contract link.

### 3.3 Issues triage (comment + label)

| Issue | Link to | Action |
|---|---|---|
| #12 auth | FR-AUTH-1..6 | Keep; owner A; milestone M1 |
| #11 combat | FR-BATTLE-1..4 | Keep; owner A; milestone M2 |
| #10 renderer | FR-UI-1..4 | Keep; owner B; milestone M1 |
| #9 XP | FR-XP-1..5 | Keep; owner A; milestone M1 |
| #1/#2/#3/#6/#7 content | content pipeline | Keep; tag `good first issue` after schema |
| #25/#26 duplicate PRs | — | Close with thanks + link to roadmap |
| #8 fetcher | merged | Reference for adapter ideas |

### 3.4 Repo setup (B)

- `package.json`: `type: module`, `engines.node >=22`, scripts (`lint`, `typecheck`, `test`, `test:coverage`, `test:e2e`, `demo`, `validate`), deps per ADRs.
- `tsconfig.json` (`allowJs`, `checkJs`, `noEmit`), ESLint flat config, Prettier.
- Fix CI: run on all paths; matrix OS × Node; add e2e job with `COMMITQUEST_ENGINE=fake`.
- Branch protection: required checks, one review, no direct pushes.
- `.gitignore` for data dirs? Tests use temp dirs; never commit `state.json`/journals.

**Gate:** CI green on `main`; upstream merged; content validates; fake engine skeleton present.

---

## 4. Continuous integration (every PR)

```bash
npm ci
npm run lint
npm run typecheck
npm run validate          # Ajv content + semantic checks
npm test                  # unit + integration (no network)
npm run test:contract     # real + fake engine against shared suite
npm run test:e2e          # COMMITQUEST_ENGINE=fake
npm run test:coverage
```

- **Matrix:** `ubuntu-latest`, `macos-latest`, `windows-latest` × Node `22`, `24`.
- **No network/secrets** in PR CI. GitHub is faked.
- **Nightly (optional):** live public smoke with a dedicated token; failures open an issue, don't block merges.
- **Artifacts:** coverage, golden snapshots on failure, `npm pack` tarball for RC.

---

## 5. Integration environments

| Env | Engine | Data | Used for |
|---|---|---|---|
| `fake` | `createFakeEngine` scenarios | in-memory fixtures | All UI dev, e2e, CI |
| `fixture-replay` | real engine + fake GitHub | recorded sanitized JSON | Engine integration, sync determinism |
| `sandbox` | real engine + real GitHub | a test account, public scope | Weekly smoke, backfill validation |
| `demo` | real engine, `--demo` seed | local | Offline demo, screenshots |
| `local` | real engine + user token | user's data dir | Manual QA, dogfooding |

`COMMITQUEST_ENGINE=fake` must work for every command; `COMMITQUEST_DATA_DIR`/`COMMITQUEST_CONFIG_DIR` isolate tests.

---

## 6. Merge order & integration checkpoints

### Week 0

1. `docs/blueprint` (both) → merge.
2. Upstream reconciliation (A) → merge.
3. Repo setup + CI (B) → merge.
4. `src/shared/**` + contract tests (A, B review) → merge.
5. Fake engine + scenarios (A) → merge.
6. CLI shell + theme + plain dashboard (B) → merge.
**Checkpoint C0:** fake dashboard renders; contract tests green.

### Week 1

7. Store/journal/config/content (A) → merge (tested in isolation).
8. Event ingestion + normalize + sync (A) → merge.
9. XP/level/streak + demo seed (A) → merge.
10. Ink dashboard/profile + sync progress + JSON (B) → merge.
**C1:** vertical slice against fake + sandbox; idempotency test.

### Week 2

11. Backfill + coverage labels (A).
12. Stats/class/achievements/quests engine + migrations (A).
13. Inventory/quests/achievements views + a11y (B).
**C2:** progression fixtures; no ANSI in pipes; 40/80/120 widths.

### Week 3

14. Battles/combat/loot/equip + buffs (A).
15. Battle/inventory/quest flows + e2e (B).
**C3:** deterministic battle golden; e2e green; contract suite real vs. fake.

### Week 4

16. Recovery/doctor/rate-limit/private/timezone hardening (A).
17. Error copy, cross-platform QA, docs, performance (B).
18. Real 90-day backfill on sandbox (both).
**C4:** RC; contracts frozen.

### Week 5

19. Packaging, README, demo, security review, publish.
**C5:** v1.0.0.

---

## 7. Seam verification checklist (every checkpoint)

- [ ] `createEngine()` implements every method; stubs throw typed errors.
- [ ] Fake passes the same contract suite as real.
- [ ] No `src/cli/**` import of `src/engine/**` internals, Octokit, `fs`, or journal.
- [ ] No `src/engine/**` import of Ink/React/Commander or `process.exit`/stdout.
- [ ] DTOs validate against `src/shared/contracts.js` (Zod or assert helper).
- [ ] Error codes → exit codes match the table.
- [ ] `--json` envelope stable; no ANSI/prompts in non-TTY.
- [ ] `COMMITQUEST_ENGINE=fake` runs all implemented commands.
- [ ] Fixtures are schema-valid and deterministic.

---

## 8. Real-data integration (sandbox)

**Setup**

- Dedicated GitHub account/token with public scope only (private only for a separate opt-in test).
- `COMMITQUEST_DATA_DIR` in a temp folder; `GITHUB_TOKEN` from env.
- Record rate-limit headroom before/after.

**Procedure**

1. `commitquest init --backfill-days 30` → verify reveal, class, labels.
2. `commitquest sync --json` twice → second: `newActivities: 0`, no new XP.
3. `commitquest dashboard --plain` vs. `--json` → same values.
4. `commitquest doctor` → auth/rate/storage/coverage pass.
5. `commitquest stats --explain` → formulas/inputs sane.
6. Force a merge PR on the sandbox → sync → battle deterministic (record seed; re-sync → same).
7. `commitquest export` → inspect no secrets.
8. Delete data dir; re-init → same character totals (within aggregates; events identical).

**Acceptance**

- No duplicates; no crashes; no secrets; rate-limit messages correct.
- 90-day backfill respects caps and labels.
- Timezone: run with `--timezone` across a boundary; daily keys shift correctly.

---

## 9. Data migration integration

- Migrations ship with the code that needs them; run on load; backup first.
- Test with a v0 fixture journal + state → migrate → validate.
- Content migration (`id`/`slot`) runs once via `scripts/migrate-content.js`; CI validates the migrated `data/**`.
- **Forward-only:** downgrades are unsupported; keep `state.json.bak.*`.
- Integration rule: never merge a schema change without its migration + fixture test.

---

## 10. Cross-platform integration

| Area | Windows | macOS | Linux |
|---|---|---|---|
| Paths | `env-paths` + overrides | same | same |
| Terminal | Windows Terminal, PowerShell, cmd (ASCII fallback) | Terminal/iTerm | common + tmux |
| Colors | `supports-color`; `NO_COLOR` | same | same |
| Keychain | verify `@napi-rs/keyring`; env fallback | Keychain | Secret Service/libsecret; env fallback |
| Newlines | avoid raw `\n` in snapshots where CRLF differs; normalize in tests | | |
| Shell | no shell interpolation; only `gh` exec | | |

- Manual QA matrix each RC; capture screenshots.
- UI snapshots normalize line endings and strip ANSI by mode.

---

## 11. Failure & rollback

| Situation | Action |
|---|---|
| A PR breaks `main` | Revert immediately; fix forward on a branch; re-run all checks |
| Contract drift discovered | Stop feature work; RFC + shared update + fake + tests; rebase both branches |
| Migration bug | Restore `state.json.bak.*`; ship fix + test; never hand-edit journals |
| Bad release | `npm deprecate` the version; publish patch; document in release notes |
| Data corruption in the wild | `doctor --repair` (rebuild snapshot from journal, truncate invalid tail) + guidance |
| Upstream conflict | Re-run reconciliation on a branch; do not force-push `main` |

**Rollback-safe features:** incomplete commands are not registered; risky changes behind flags; migrations are additive.

---

## 12. Release integration (M4)

1. `npm ci && npm run lint && npm run typecheck && npm test && npm run test:e2e`
2. `npm pack` → inspect contents (`src`, `data`, README, license; no tests/secrets).
3. Install tarball in a clean dir: `npm i -g ./commitquest-1.0.0.tgz`; run `commitquest --version`, `init --demo`, `dashboard --plain`, `doctor`.
4. Test on Windows/macOS/Linux (VMs or CI).
5. `npm publish --provenance` (verify name first); tag `v1.0.0`.
6. Post-publish smoke: `npx commitquest@1.0.0 --version`.
7. Release notes: features, scopes, known limits (30-day events, aggregates), credits (PR #24 author if reused), upgrade notes.

**Go/No-Go:** all P0 acceptance criteria; security review; no open P0 bugs; docs complete; demo offline works.

---

## 13. Communication & ownership during integration

- Integration owner alternates by week (A Week 1, B Week 2, …) to avoid a single bottleneck.
- Daily standup includes: merged, in review, blocked, contract changes.
- Weekly checkpoint demo uses the `demo` env, not local state.
- All integration decisions recorded in the PR/ADR, not chat.

---

## 14. Integration risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Upstream merge conflicts | Medium | Medium | Reconcile early (Phase 0); docs win conflicts; audit code |
| PR #24 duplication | High | Low | Coordinate; reference; credit; don't merge as-is |
| Fake/real divergence | Medium | High | Shared contract suite on both |
| GraphQL behavior differences | Medium | High | Fixture replay + sandbox; honest labels |
| Windows path/lock issues | Medium | Medium | Atomic writes, retries, CI on Windows |
| Migration data loss | Low | High | Backups + repair + fixtures |
| Release packaging misses `data/` | Medium | High | `npm pack` inspection test |
| Contributor confusion | Medium | Low | Contracts + issue comments + CONTRIBUTING |
