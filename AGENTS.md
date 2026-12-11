# AGENTS.md

Guidance for contributors and coding agents working on CommitQuest. Read this first; it points to the documents that hold the details.

## What this is

CommitQuest is a local-first CLI that turns a developer's GitHub activity into an RPG character: XP, levels, streaks, quests, loot and battles. There is no server and no telemetry. Everything is stored in a local data folder.

- JavaScript (ES modules) on Node 22+, with JSDoc types and no build step. Typechecking with `tsc` and linting come with the tooling work; until that is on `main`, `npm test` is the only automated check.
- [`docs/PRD.md`](docs/PRD.md) is the **normative** spec. When code, docs and the PRD disagree, the PRD wins; fix the disagreement in the issue that owns the rule, not silently in code.
- [`CONTRIBUTING.md`](CONTRIBUTING.md) covers adding game content and the basic PR rules.
- The CLI is the first stage of the project. The planned next stage is an online battle platform. See [Direction](#direction-cli-first-online-battles-next) for what that means for your changes.

## Commands

```bash
npm install
npm test        # node --test (everything under test/), then content validation
```

Run `npm test` before every push. Tests must not use the network, the real clock or your real home folder.

## Where things go

The code has two sides that meet at one interface: the **engine** (rules, GitHub, storage) and the **CLI/UI** (commands and rendering). Some of these paths (`src/shared/`, `src/engine/`, the contract suite) and the tooling (`tsc`, linting) are being added by work that hasn't reached `main` yet. This is the intended layout, and folders appear as that work lands.

| Path | Holds | Must not |
|---|---|---|
| `src/shared/` | Contracts both sides use: DTO typedefs and the `Engine` interface, `CommitQuestError` and the `CQ_*` codes, enums, version constants | Contain behaviour beyond tiny helpers |
| `src/engine/index.js` | `createEngine()`, the only way the CLI reaches the engine | Do any I/O when called |
| `src/engine/domain/` | Pure game rules: levels, streaks, XP, later quests and combat | Touch I/O, `Date.now()`, `Math.random()`, `process` or module-level mutable state |
| `src/engine/ingest/` | Talking to GitHub: Octokit client, auth, error mapping, ETag cache | Contain game rules |
| `src/engine/store/` | The data folder: journal, snapshot, lock, migrations | Be bypassed; nothing else writes the data folder |
| `src/engine/sync/` | Orchestration: fetch, normalize, plan, one store write. Takes the client and the store as parameters | Import a concrete client or store |
| `src/engine/testing/` | Fake engine, fake GitHub, the contract suite | Be imported by production code (except the fake switch in `createEngine`) |
| CLI/UI (`src/index.js`, `src/cli/`, `src/ui/`) | Commands and rendering | Import engine internals, Octokit or `fs`; import only `src/engine/index.js` and `src/shared/` |
| `data/` | Game content (JSON) and its schemas, loaded by `src/content-loader.js` | Hold code |
| `test/` | `node:test` files, mirroring `src/` (for example `test/unit/...`) | |

Dependencies point one way: **CLI/UI → engine entry → sync → (domain, ingest, store) → shared.** Nothing imports upward. `domain` imports nothing outside `domain` and `shared`.

New feature? Put the rule in `domain`, the I/O behind `ingest` or `store`, and the wiring in `sync` or the engine entry. Pass dependencies in as arguments instead of importing them, so a fake can replace them in tests.

## Project flow

Reviews are easier when every change keeps the flow the project expects. Two flows matter.

### How the app runs (the intended sync flow)

This is the intended flow. The engine that implements it is being added by open work. Today the entry points on `main` are `src/index.js` (the bin, still a placeholder), `src/github.js` (fetches a user's public events) and `scripts/validate.js` (content validation); there is no journal, lock or award logic yet.

1. **Auth** is resolved in this order: `GITHUB_TOKEN`, the OS keychain, `gh auth token`, then a prompt. The prompt only happens in an interactive terminal: with `--json` or without a TTY nothing prompts, and a missing token fails with `CQ_AUTH_MISSING` (exit 3) and a fix hint. The token is validated before anything is written.
2. **Fetch** GitHub events (REST, with ETag so a 304 fetches nothing, at most 3 pages), and backfill from GraphQL only for days the events don't cover. This happens **before the lock**, so a slow network never blocks other runs.
3. **Normalize** into activities with stable ids. Bots, merge commits and other people's events are dropped here.
4. **Under the store lock:** load state, skip ids already in the journal, sort by `(occurredAt, id)`, award XP using the streak as of each activity's own date, and resolve one battle per merged PR.
5. **Write** the activities, then the awards and battles, in one durable append. Then write the snapshot atomically and release the lock.

**The durable append in step 5 is the commit point.** A network error, a rate limit or a cancel before it leaves local state unchanged, including any cached ETag (see "Advance the cache only after the write"). Everything from one sync is written in one append, in dependency order, as one **write group**: the first entry carries `batch: <n>`, and a group cut short at the end of the journal (a crash or a short write) is dropped whole on the next read, so a battle is never replayed without its XP or item grant. A partial last line is dropped too. The next sync plans the dropped entries again, and stable ids make that safe. Replacing `character`, `streak` or `coverage` is journaled in the same group as a `state_set` entry with a stable id, so it survives a crash with the facts it belongs to and a retry never replays it over a newer value. If the process stops after the append but before the snapshot is written, the next run replays the journal tail to rebuild the snapshot. Reads take no lock and never write. Only the CLI renders errors; the engine throws typed ones. If a change alters this order, say so in the PR and update this section in the same PR.

### How work moves (issue to merge)

- **Start from an issue.** For anything large, comment on the issue first so the approach is agreed.
- **Branch from an up-to-date `main`**, with a short-lived branch: `feat/engine-<topic>`, `feat/cli-<topic>`, `fix/<topic>` or `docs/<topic>`.
- **Open the PR as a draft.** Mark it ready when the checks pass and the description is complete: what and why, how it was tested, the risk and how to roll it back, and screenshots for UI changes.
- **Checks before review:** `npm test`, plus the typecheck and lint where configured, and the contract suite for any engine change once it is on `main`.
- **Cross-review.** The engine side reviews UI use of the DTOs and errors; the CLI side reviews the engine's API and messages. Contract PRs are reviewed first.
- **Merge** with a squash, delete the branch, and never push to `main` directly.
- **Blocked on a seam for more than a couple of hours?** Ask the other side. Don't invent a parallel type.

## Contracts

- Anything under `src/shared/` is a contract change. It needs review from **both** sides (engine and CLI), and additive changes are preferred. Never rename or remove a DTO field silently; a breaking change bumps `ENGINE_API_VERSION`.
- Update the fake engine and the contract suite in the **same PR** as a contract change.
- Keep PRs independent where you can. If two PRs must carry the same shared file, make the copies byte-identical so they merge cleanly in either order. If one truly needs another first, say so at the top of the description.
- Engine methods are `async` and **throw** `CommitQuestError`; they never return `{ ok: false }`. A call that throws before it commits leaves no state behind; one that fails after the durable append is recovered by replaying the journal tail on the next run.
- DTOs are plain camelCase JSON: no `Date`, no `undefined`, no class instances.
- Game content in `data/` is snake_case; internal DTOs are camelCase.

## Determinism, idempotency and concurrency

These are the rules most easily broken by a "small" change.

- **Same input, same output, in any order.** Activities that are processed together are sorted by `(occurredAt as an instant, id)`, so the order they arrive in doesn't change the result. Inject the clock and any randomness; never read them inside domain code.
- **Stable ids.** Every stored fact has an id derived from its source (`act:`, `award:`, `battle:` ...). Writing an id that already exists is a no-op. Never use a timestamp or a counter as an id.
- **Awards are immutable.** Each stores its base XP, multiplier and `rulesVersion`. A rule change applies to new events only; history is never recomputed.
- **Late activity is an open question.** Because awards are immutable, an older activity that arrives in a later sync does not change awards already written. For example, if a day-2 pull request is synced before a day-1 commit, the day-2 award keeps the streak it had at the time, while syncing both together would give it a higher one. The PRD asks for out-of-order input to produce correct awards (FR-SYNC-4) and for immutable awards (section 14), and it does not say how backdated activity should reconcile the two. Until the maintainers decide, don't change this behaviour, and raise it on the owning issue.
- **Write order.** An activity is written before the awards and battles derived from it, in one durable append per sync.
- **Advance the cache only after the write.** An ETag, or any "seen up to here" marker, is saved only after the data it covers is durably stored. If it is saved earlier, a cancel or crash after the fetch makes the next run skip events it never kept.
- **One writer at a time.** Every read-modify-write of the data folder happens inside the store's transaction, with the lock held. Do network calls **before** taking the lock and decide what to write inside it.
- **Don't trust the caller.** Deduplicate in the store; a retried or concurrent call must not double-award.
- **Local dates.** Streaks and daily caps use the user's local calendar date, computed with an explicit time zone. Timestamps carry a UTC offset.

## When the spec is unclear

- If the PRD, an issue or a doc contradicts itself or is silent, don't guess and don't pick quietly. Implement the part that is clear, state the open question in the PR description, and raise it on the owning issue.
- Don't build for a feature that isn't defined. Add an abstraction when a second real use exists, not before.
- Keep changes focused. Don't refactor or reformat code you aren't changing, even if it is untidy; mention it in the PR instead.

## Direction: CLI first, online battles next

The CLI is the first stage of the project. The planned next stage is an **online battle platform**. That is a direction, not a current requirement: `docs/PRD.md` defines today's scope (it lists multiplayer, leaderboards and social features as v1.0 non-goals), and nothing here asks you to build online features now.

What it does ask is that the architecture decisions in your PR leave the door open, so the online stage is an addition and not a rewrite. Prefer:

- **Clear boundaries.** Domain rules, contracts, adapters, persistence and sync stay in their own places (see "Where things go"), and rules don't know where data lives, how it arrived or how it is shown.
- **Stable contracts.** Changes under `src/shared/` are additive and versioned, so a second kind of client can use the same contract.
- **Deterministic, testable domain logic.** A battle's outcome should be a pure function of explicit inputs (the seed, both sides' data and the rules version), so it can be replayed and checked anywhere. No hidden state, clock or randomness inside the domain.
- **Safe concurrency and idempotency.** Stable ids, one writer at a time, and a store that deduplicates, so a retried or concurrent call can't double-award or corrupt data, whoever is calling.
- **Outside systems behind interfaces, passed in.** GitHub today, and a network service beside it later, so a second implementation is an addition.
- **One implementation of each rule.** Fakes, sync helpers and scripts call the domain; they don't copy it, so a local result and a shared one can't disagree.
- **A stable account id beside the username** when you add or change user data. Logins can be renamed.
- **Private and shareable data kept distinguishable**, so a future view can't expose what the user kept private.
- **Don't build ahead.** Add an interface or option when a second real use exists. Until online features are defined, stop at keeping the door open.

## Style

- **No semicolons** and prefer `const` (both from `CONTRIBUTING.md`). The formatting conventions (single quotes, 120 columns, trailing commas) follow the existing engine code and the Prettier config that comes with the tooling work.
- ES modules, with the `node:` prefix for built-ins. Start source files with `// @ts-check` and type with JSDoc.
- File names are kebab-case, one concept per file, and tests are `<name>.test.js`.
- Comments say why, not what. Refer to issues by number; don't leave TODOs without one.
- Tokens never appear in logs, errors, state or test output. Keep them in a wrapper that prints as redacted, and scrub error text before it leaves the engine.

## Tests

- Test behaviour, not implementation. Cover the failure paths too: retries, duplicates, crashes, out-of-order input, bad input. Assert that **nothing changed** after a failure before the commit point; after a failure past the durable append, assert that the committed facts are kept and that the next run recovers them by replaying the journal.
- A new rule gets boundary fixtures (for example levels 1, 2, 3, 12 and 99).
- The engine contract suite (`src/engine/testing/contract.js`) must pass for the fake engine and, later, the real one.
- Use temporary folders and injected clocks. A test that depends on the machine's time zone or locale is a bug.

## Reviewing

To review a PR, run `/review-pr <number>` (see [`.claude/skills/review-pr/SKILL.md`](.claude/skills/review-pr/SKILL.md)). It never modifies the PR, reviews in sections, and reports only findings it has verified. Running a PR's tests runs its code, so it asks before doing that.

For a deeper review of future growth and engine safety, add a focus (`growth`, `concurrency`, or both). A ready-made prompt:

```
/review-pr <number> growth concurrency
Check two things. (1) Growth: does this change keep the design open for the planned next stage, an online battle platform, without rewriting the architecture? Trace how domain rules, identity, persistence and sync would have to change, and recommend only what the current code justifies, separating "do now" from "defer until the feature is defined". (2) Concurrency and idempotency: look for races between simultaneous syncs, duplicate or retried events, overlapping histories, daily caps, streaks and backdated activity, and prove each concern with a concrete interleaving or retry scenario. Report only verified findings.
```

## Pull requests

- One focused change per PR, with a Conventional Commit title (`feat(engine): ...`) and a short, plain commit message. Keep the history to one commit per PR.
- Aim for roughly 400 changed lines, not counting tests and fixtures. Split engine work from UI work.
- Say what changed, why, and how you tested it. List any decision the docs left open, and what you did **not** do.
- Don't edit files the other side owns without their review. If a PR needs another PR first, say so in the description; otherwise keep PRs independent.
