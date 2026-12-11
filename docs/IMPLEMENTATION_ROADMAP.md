# CommitQuest — Implementation Roadmap

> Phase 5 deliverable. A 6-week plan for two developers, with milestones, parallel tracks, gates, and a cut list.
> Estimates assume ~1 focused developer-week = 5 days. Both developers are full-time on this.

---

## 1. Strategy

- **Vertical slice first:** prove `init → sync → dashboard` end-to-end with fake data in Week 1, then deepen.
- **Contract-first:** freeze the engine/CLI seam in Week 0 so both tracks proceed independently.
- **Trunk-based:** short-lived branches, `main` always green, incomplete features behind flags/commands.
- **Demo every week:** a runnable `COMMITQUEST_ENGINE=fake npx commitquest` artifact at each gate.
- **Cut list ready:** if time slips, ship the P0 loop; defer P2s without breaking contracts.

---

## 2. Timeline (6 weeks)

```
Week 0  Contracts & foundations        ──► M0
Week 1  Vertical slice (fake + real)   ──► M1
Week 2  Progression systems            ─┐
Week 3  Game systems (battles/loot)    ─┴► M2
Week 4  Integration hardening          ──► M3 (release candidate)
Week 5  Polish, docs, content, launch  ──► M4 (publish)
Week 6  Buffer / fixes / post-launch   ──► v1.0.1 if needed
```

---

## 3. Milestones & gates

| Milestone | End | Must be true |
|---|---|---|
| **M0 Contracts** | Week 0, Day 3 | `src/shared` types/errors/enums; full `Engine` interface; fake engine scenarios; contract tests skeleton; CI (lint/typecheck/test) on all paths; ADRs accepted. |
| **M1 Vertical slice** | Week 1, Day 5 | `init --demo` + `sync` (incremental events) + `dashboard` + `profile` work against fake **and** real engine; JSON envelope; idempotent sync test; `npx` from repo works. |
| **M2 Game systems** | Week 3, Day 5 | Streaks, stats, class, battles, loot, inventory/equip, achievements, quests (engine + views); all P0 acceptance fixtures pass; Ink screens for dashboard/profile/battle/inventory/quests. |
| **M3 Release candidate** | Week 4, Day 5 | 90-day backfill, migrations, recovery, doctor, error states, a11y matrix, performance targets, cross-OS CI green, real-account smoke, docs draft. |
| **M4 Launch** | Week 5, Day 5 | npm pack/install verified, README/demo, content minimums, security review, launch checklist done, tag `v1.0.0`. |
| **Buffer** | Week 6 | Fix launch issues; no new scope. |

---

## 4. Workstreams

### Person A — Engine & Data

| Week | Deliverables |
|---|---|
| 0 | `src/engine/index.js` skeleton + full method signatures throwing `CQ_NOT_INITIALIZED`; `src/shared/contracts.js`; fake engine (`new/mid-game/end-game/corrupt/latency/error`); domain XP/levels with tests; journal/store/lock/config/paths with crash fixtures; content loader + Ajv validation; fake GitHub client. |
| 1 | Event ingestion (REST pagination/ETag), normalize/dedupe, incremental sync, award pipeline (chronological), demo seed, `init`/`sync`/`getDashboard`/`getProfile`/`getStats`; idempotency tests. |
| 2 | GraphQL backfill + coverage labels, streak, class detection, achievements, quests engine, status; migrations v0→v1; `doctor` core. |
| 3 | Battles + seeded combat + loot + inventory/equip + buffs; battle persistence; quest claims; performance pass; contract tests vs. fake. |
| 4 | Recovery/repair, rate-limit/error mapping, private scope, timezone/DST fixtures, content expansion + cross-ref validation, engine docs, coverage ≥ 85% domain. |
| 5 | Fixes from integration/launch; support B on real-data edge cases; final content balance. |

### Person B — CLI & UX

| Week | Deliverables |
|---|---|
| 0 | Commander skeleton + global flags; output envelope/error mapping; theme/tokens/capability detection; plain renderers for dashboard/profile; clack onboarding; snapshot harness; CI e2e job with fake engine. |
| 1 | Ink dashboard/profile/stats/status; sync progress; default-command behavior; `--json`/`--plain` matrix; help text; first-run flow against fake engine. |
| 2 | Inventory/quests/achievements screens; key handling; empty/loading/error states; narrow-width layouts; `NO_COLOR`/Unicode/no-animation; golden tests. |
| 3 | Battle reveal screen; toast/level-up/loot moments; quest claim/equip flows; doctor view; motion/perf polish; e2e flows. |
| 4 | A11y audit, cross-platform terminal QA, error copy, README/quickstart, demo script/GIF, `npm pack` UX checks, release notes draft. |
| 5 | Launch polish, docs screenshots, final QA, publish support. |

---

## 5. Dependencies & critical path

```
shared contracts ──► fake engine ──► CLI shell ──► vertical slice (M1)
       │                                  │
       └──► store/journal ──► sync ──► XP/levels ──► stats/streak/class
                                      │
                                      └──► battles/loot/inventory ──► quests/achievements
                                                                          │
                                                              integration ──► RC ──► launch
```

- **Hard dependency:** fake engine (A, Week 0) unblocks all of B's work. Do not slip.
- **Critical path:** contracts → sync → awards → battles → integration. Inventory/quests can slip to Week 4 if needed.
- **Parallelism rule:** B never waits for real engine; A never waits for UI.

---

## 6. Week-by-week detail

### Week 0 — Contracts & foundations (M0)

**A**
- [ ] `src/shared/{contracts,errors,event-kinds,version}.js` (with B review).
- [ ] Engine factory + all methods stubbed; `ENGINE_API_VERSION`.
- [ ] Domain: `xp.js`, `level.js` + boundary tests.
- [ ] Store: paths (env override), lock, journal append/replay, atomic snapshot, config load/save; crash-tail fixture.
- [ ] Content loader + Ajv + semantic checks; `scripts/validate.js` refactor.
- [ ] Fake GitHub + fake engine (all scenarios, latency/error injection).
- [ ] Contract test skeleton (runs against fake).

**B**
- [ ] `src/index.js` bin shim; `cli/main.js`; command registry; help/version.
- [ ] Global flags + `output.js` envelope; `cli/errors.js` exit mapping.
- [ ] Theme tokens + symbols + capability detection (`NO_COLOR`, unicode, width).
- [ ] Plain renderers: dashboard, profile; snapshot harness.
- [ ] clack onboarding scaffold (fake auth).
- [ ] CI: lint, typecheck, test, e2e-with-fake on 3 OSes; fix `data/**`-only trigger.

**Gate:** `COMMITQUEST_ENGINE=fake npx commitquest dashboard` renders; contract tests green; CI green.

### Week 1 — Vertical slice (M1)

**A**
- [ ] REST events: pagination (≤3×100), ETag/304, timeout, error mapping.
- [ ] Normalize all event kinds; stable IDs; dedupe.
- [ ] Chronological award pipeline; streak multiplier at event time; commit caps; bot/merge filters.
- [ ] `init` (real + demo), `sync`, `getDashboard`, `getProfile`, `getStats`, `getStatus`.
- [ ] Journal→snapshot fold; idempotency + re-sync tests.
- [ ] Demo fixture character (deterministic).

**B**
- [ ] Ink dashboard/profile/stats/status with theme.
- [ ] Sync progress UI (phases) + summary/level-up toast.
- [ ] Default command: dashboard, auto-sync if stale + TTY.
- [ ] `--json`/`--plain` for all implemented commands.
- [ ] Help/usage copy; error views (auth/rate/network).
- [ ] First-run flow end-to-end with fake engine.

**Gate:** demo + real-account sync work; second sync awards 0; dashboard at 40/80/120 cols; JSON valid.

### Week 2 — Progression systems (M2 part 1)

**A**
- [ ] GraphQL backfill (≤1y window), coverage labels, legacy XP caps.
- [ ] Streak (local dates, DST fixtures), `focused` label.
- [ ] Stats formulas + `explain`.
- [ ] Class detection + stability rule + provisional flag.
- [ ] Achievements evaluation + rewards.
- [ ] Quest engine: periods, progress, claims (idempotent), seed content.
- [ ] Migration v0→v1 + content migration (IDs/slots).
- [ ] `doctor` core checks.

**B**
- [ ] Inventory/quests/achievements screens; keyboard nav.
- [ ] Empty/loading/error states for each.
- [ ] Narrow layouts; ASCII fallback; `--no-animation`.
- [ ] Claim/equip flows (against fake).
- [ ] Golden tests for all screens × color/unicode/width.

**Gate:** all progression fixtures pass; views render real/fake data; no ANSI in pipes.

### Week 3 — Game systems (M2)

**A**
- [ ] Battle scoring/tiers/monster selection (seeded).
- [ ] Player snapshot as-of merge; rounds; crit/variance; tie-break.
- [ ] Loot rolls, unique handling, inventory ops, equip validation, buffs.
- [ ] Battle/quest/achievement journal entries; replay-stable.
- [ ] `battles`, `getBattle`, `claimQuest`, `equip/unequip`.
- [ ] Contract tests real vs. fake; performance pass.

**B**
- [ ] Battle reveal screen (rounds, crits, outcome, loot).
- [ ] Inventory inspect/equip/unequip UX; toast.
- [ ] Quest claim UX; claimable badges on dashboard.
- [ ] Achievement detail/filters.
- [ ] Level-up/loot/achievement moments; reduced-motion path.
- [ ] e2e: init→sync→battle→loot→equip→quest claim.

**Gate:** deterministic battle golden; inventory/quests stable; e2e green.

### Week 4 — Integration hardening (M3)

- [ ] Real 90-day backfill on a test account; verify labels/caps/no duplicates.
- [ ] Recovery: kill mid-sync, corrupt snapshot/journal, stale lock, disk errors.
- [ ] Rate-limit/auth/scope error paths; private repo opt-in.
- [ ] Cross-OS manual QA (Windows Terminal/cmd, macOS, Linux; tmux).
- [ ] A11y matrix + screen-reader plain mode; `NO_ANIMATION`.
- [ ] Performance measurements vs. targets; fix regressions.
- [ ] Content minimums + balance review; contributor docs.
- [ ] README quickstart/scopes/troubleshooting; doctor/redact docs.
- [ ] RC tag; freeze contracts.

**Gate:** RC checklist; no P0 bugs; coverage/quality gates.

### Week 5 — Launch (M4)

- [ ] Fix RC findings; final copy/polish.
- [ ] `npm pack` inspect; install from tarball; verify bin on 3 OSes.
- [ ] Demo GIF/asciinema; screenshots; launch notes.
- [ ] Security review (tokens/logs/redaction/deps).
- [ ] Verify npm name; publish with provenance; tag `v1.0.0`.
- [ ] Post-launch issue triage plan.

### Week 6 — Buffer

- [ ] Address launch feedback; patch release; no new features.

---

## 7. Cut list (in order, if behind)

1. Story quests / issue-based quests (P2).
2. Interactive battle reveal (keep plain battle log).
3. Themes/localization.
4. Export/import.
5. Background/auto-sync.
6. Full 365-day backfill (keep 90).
7. Fancy Ink animations (keep static frames).

**Never cut:** idempotency, auth safety, plain/JSON modes, error states, level/XP correctness, deterministic battles.

---

## 8. Risks to schedule

| Risk | Trigger | Response |
|---|---|---|
| Fake engine slips | Week 0 | B pairs with A; hand-write fixtures; reduce scenarios |
| GraphQL quirks | Week 2 | Fall back to 30-day detailed + shorter backfill; ship honest labels |
| Ink portability | Weeks 1–4 | Increase plain-mode coverage; Ink only for 3 screens |
| Contract churn | Any | Freeze at M0; changes need ADR + both devs; additive only |
| Content gaps | Week 4 | Seed minimums earlier (Week 2); templates |
| Launch blockers | Week 5 | Cut list; delay 1 week max |

---

## 9. Definition of done (per task)

- Code + tests; lint/typecheck; no secrets; contract tests if seam touched.
- Docs updated (README/ADR/contracts) if behavior changed.
- Reviewed by the other developer.
- Works in plain + JSON + interactive (where applicable).
- Cross-platform considered (paths, newline, width, color).
- No new dependency without justification.

---

## 10. Success at each gate (demo script)

- **M0:** fake dashboard + profile; `--json`; contract tests.
- **M1:** `init --demo`; `sync` twice (second = 0); real account sync; dashboard.
- **M2:** streak/class/stats correct; battle deterministic; loot/equip; quest claim.
- **M3:** 90-day real backfill; kill/restart; doctor; 3 OSes; a11y.
- **M4:** `npx` install from npm; demo offline; published.
