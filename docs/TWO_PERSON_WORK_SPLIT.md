# CommitQuest — Two-Person Work Split

> Phase 5 deliverable. Defines ownership, the shared contract process, branch/PR workflow, cadence, and conflict avoidance so two developers ship in parallel without rework.

---

## 1. Roles

| | **Person A — Engine & Data** | **Person B — CLI & UX** |
|---|---|---|
| Focus | Correct, deterministic, testable game logic + data | Delightful, accessible, scriptable terminal UX |
| Owns | `src/engine/**`, `data/**`, `scripts/**` | `src/cli/**`, `src/ui/**`, `src/index.js` |
| Tests | `tests/unit/engine/**`, `tests/integration/**` | `tests/unit/ui/**`, `tests/e2e/**`, `tests/golden/**` |
| Docs lead | `docs/architecture/*`, engine ADRs | `docs/research/CLI_UX*`, README/help |
| Also | fake engine, fixtures, migrations, content schema | CI, packaging UX, cross-platform QA |
| Never edits | CLI/UI renderers, help copy | engine internals, journal format, domain rules |

**Shared (both must approve):** `src/shared/**`, `package.json`, lockfile, `tsconfig.json`, lint/format config, `.github/workflows/**`, `tests/contract/**`, `tests/fixtures/**`, `docs/PRD.md`, this file.

---

## 2. The seam (why this works)

The only integration surface is the **`Engine` interface** in `MODULE_CONTRACTS.md`:

- B codes against `createFakeEngine()` from Week 0; A implements the real engine to the same interface.
- Contract tests run against **both**; a green fake does not excuse a red real engine.
- DTOs are plain JSON; B never imports engine internals, Octokit, `fs`, or the journal.
- A never prints, exits, or imports UI/Commander.

**If the seam is wrong, stop and fix the contract — do not work around it.**

---

## 3. Contract change process

1. Open a short RFC (issue or PR description): what, why, impact on both sides.
2. Update `src/shared/contracts.js` + the relevant doc (`MODULE_CONTRACTS.md` / `DATA_MODELS.md` / PRD).
3. Both developers approve. If breaking, bump `ENGINE_API_VERSION` (and note migration).
4. A updates the fake engine + contract tests **in the same PR**.
5. B updates renderers/commands; merge only when both sides are green.

**Rules**

- Additive changes preferred; never rename a DTO field silently.
- No direct edits to the other person's owned files without a PR + review.
- Contract PRs are top priority; review within one business day.

---

## 4. Branching & PRs

- **Trunk-based:** `main` is always green and demoable.
- Branches: `feat/engine-<topic>`, `feat/cli-<topic>`, `fix/<topic>`, `docs/<topic>`; short-lived (≤ 3 days).
- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), imperative, scoped.
- PR size ≤ ~400 changed lines where possible; split engine/UI.
- Every PR: description, screenshots/asciinema for UI, test plan, risk, rollback.
- Required checks: lint, typecheck, unit, integration, contract, e2e(fake), content validation.
- **Cross-review mandatory.** A reviews B's DTO usage and error handling; B reviews A's API ergonomics and messages.
- Squash merge; delete branch.
- No direct pushes to `main`; admins follow the same rule.

---

## 5. Daily/weekly cadence

| When | What | Output |
|---|---|---|
| Daily, 15 min | Standup: done / next / blockers / contract questions | Updated board |
| Daily, async | PR reviews within 1 business day | Merged PRs |
| Wednesday | Integration check: pull `main`, run fake + real smoke | Green or fix list |
| Friday | Demo the week's artifact + update roadmap | Gate status |
| Week 0 end | Contract freeze (M0) | Signed-off seam |
| Week 4 end | RC contract freeze | No new fields |

**Rule:** if blocked > 2 hours on a seam issue, ping the other dev; don't invent a parallel type.

---

## 6. Conflict hotspots & prevention

| File/area | Risk | Prevention |
|---|---|---|
| `package.json` / lockfile | Both add deps | Batch dependency PRs; announce; one owner per week; `npm ci` after merge |
| `src/cli/main.js` | Command registration collisions | Command registry files; one command per file; B owns |
| `src/shared/contracts.js` | Silent field drift | Contract process; both review; contract tests |
| `README.md` | Copy edits | B leads; A contributes sections via PR |
| `docs/**` | Overlapping edits | File-level ownership; new files for new topics |
| `tests/fixtures/**` | Shape drift | A owns engine fixtures; B requests additions; schema-validate fixtures |
| CI workflow | Debugging races | B owns; A reviews changes |
| `data/**` | Content vs. schema | A owns schema/loader; contributors add content; B reviews tone |

**Lockfile rule:** the person who changes `package.json` commits the lockfile; the other rebases immediately. Never hand-edit the lockfile.

---

## 7. Handoffs

### A → B (engine)

- Method is implemented + contract tests pass against real engine.
- DTO matches docs; error codes documented.
- Fake engine scenario updated.
- A posts example output (JSON) in the PR.
- B can then delete any temporary local stub.

### B → A (UI needs)

- File an issue with: screen, DTO fields needed, desired states (empty/loading/error), width/color variants.
- A adds fields additively or explains the derivation.
- No UI-only data shapes; put derived display logic in `render-model.js`.

### Escalation

- Ambiguity in PRD/contracts → stop, create an RFC, tag the other dev.
- Disagreement → default to PRD; otherwise 30-min call; decide and record in an ADR.
- Schedule risk → cut from the list in `IMPLEMENTATION_ROADMAP §7`; never cut correctness/safety.

---

## 8. RACI (key artifacts)

| Artifact | A | B | Notes |
|---|---|---|---|
| PRD | C | C | Both accountable for consistency |
| Engine API / DTOs | **R/A** | C | B consults on usability |
| CLI commands/help | C | **R/A** | A consults on domain terms |
| Journal/state schema | **R/A** | I | B consumes DTOs only |
| Content schema/content | **R/A** | C | B reviews tone |
| Ink/plain UI | I | **R/A** | A supplies data |
| CI/CD | C | **R/A** | A reviews test coverage |
| README/quickstart | C | **R/A** | A writes engine details |
| Release/publish | C | **R/A** | A verifies engine artifacts |
| Security review | **R** | **R** | Both sign off |

R=responsible, A=accountable, C=consulted, I=informed.

---

## 9. Definition of done (shared)

- Acceptance criteria in PRD met; tests at the right level.
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e` green.
- Works in `--plain`, `--json`, and interactive (if applicable).
- No secrets; tokens redacted; errors actionable.
- Cross-platform considered (paths, width, color, Unicode).
- Docs updated; ADR if a decision changed.
- Reviewed by the other developer; screenshots for UI.

---

## 10. Bus factor & knowledge sharing

- No file is understood by only one person: contract docs + code comments (where non-obvious) + read-aloud PR descriptions.
- Weekly 15-min walkthrough of a complex area (alternating owner).
- Both can run the full test suite and the demo script.
- Credentials: a shared test GitHub account for smoke tests (public scope only); never commit tokens.
- Release runbook is written and rehearsed once before launch.

---

## 11. Suggested pairing moments

- Week 0: pair on `src/shared/contracts.js` and the fake engine (highest leverage).
- Week 1: pair on the first real sync → dashboard flow.
- Week 3: pair on the battle screen + deterministic golden test.
- Week 4: pair on recovery/error paths.
- Week 5: pair on packaging/publish.

---

## 12. Communication templates

**Contract RFC**

```
Title: RFC: <change>
Why: <problem>
Change: <field/method before → after>
Impact: engine / CLI / tests / migration
Compatibility: additive | breaking (apiVersion bump)
Plan: shared → fake → engine → CLI
```

**Blocked**

```
Blocked on: <contract/decision>
Tried: <...>
Need: <specific answer or review>
Impact: <what slips>
```

**PR**

```
## What / Why
## Contract impact (none | additive | breaking)
## Screenshots / JSON sample
## Test plan
## Risks / rollback
```
