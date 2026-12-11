# CommitQuest — System Architecture

> Phase 4 deliverable. Describes the runtime architecture, data flow, storage, failure handling, security, performance, and packaging.
> Contracts are authoritative in `MODULE_CONTRACTS.md` and `DATA_MODELS.md`.

---

## 1. Context

CommitQuest is a **local-first CLI** that reads a developer's GitHub activity and turns it into an RPG character. It has no server, no database service, and no telemetry. The only external dependency is the GitHub API.

```
┌──────────┐     HTTPS      ┌──────────────┐
│  GitHub  │◄──────────────►│  CommitQuest │
│ REST +   │   token auth   │   CLI (local)│
│ GraphQL  │                └──────┬───────┘
└──────────┘                       │
                         ┌─────────▼──────────┐
                         │  Local data dir     │
                         │  journal + snapshot │
                         │  + content bundle   │
                         └────────────────────┘
```

**Design principles**

1. **Local-first**: everything works offline after a sync; no account, no backend.
2. **Deterministic**: same inputs → same game outcome (seeded combat, event-time awards).
3. **Idempotent**: re-syncing never double-awards.
4. **Auditable**: append-only journal; every XP point is explainable.
5. **Graceful**: plain/JSON modes, good errors, crash recovery.

---

## 2. Container/component view

```
┌──────────────────────────── CLI PROCESS ─────────────────────────────┐
│                                                                      │
│  bin (src/index.js)                                                  │
│    └─ src/cli/main.js  (Commander)                                   │
│         ├─ commands/*  (parse → engine call → render)                │
│         ├─ src/ui/render-model.js  (DTO → view model, pure)          │
│         ├─ src/ui/ink/**           (interactive screens)             │
│         └─ src/ui/plain/**         (strings, no Ink)                 │
│                                                                      │
│  ENGINE (src/engine/index.js)                                        │
│    ├─ services/  (init, sync, profile, quests, inventory, battles…)  │
│    ├─ domain/    (xp, level, stats, streak, class, combat, rewards,  │
│    │              achievements, quests, inventory) — PURE            │
│    ├─ ingest/    (github adapter, normalize, dedupe)                 │
│    ├─ store/     (journal, snapshot, lock, migrations, paths)        │
│    ├─ content/   (loader, registry, validation)                      │
│    └─ config/    (load/save/validate)                                │
│                                                                      │
│  SHARED (src/shared/**) contracts, errors, enums                     │
└──────────────────────────────────────────────────────────────────────┘
```

**Dependency direction:** CLI → Engine → (ingest/store/content) → `src/shared`. No upward imports. Domain is pure (no I/O, no clock, no random).

---

## 3. Repository layout (with ownership)

```
commitquest/
├── src/
│   ├── index.js                     # B: bin shim → cli/main.js
│   ├── shared/                      # BOTH (contract, review both)
│   │   ├── contracts.js
│   │   ├── errors.js
│   │   ├── event-kinds.js
│   │   └── version.js
│   ├── cli/                         # B
│   │   ├── main.js
│   │   ├── output.js                # json envelope, plain, color mode
│   │   ├── errors.js                # error → view/exit code
│   │   └── commands/*.js
│   ├── ui/                          # B
│   │   ├── render-model.js
│   │   ├── theme/                   # tokens, symbols, capability detection
│   │   ├── ink/                     # screens + components
│   │   └── plain/                   # pure string renderers
│   └── engine/                      # A
│       ├── index.js                 # public factory + Engine interface
│       ├── services/*.js
│       ├── domain/*.js              # pure rules + tests
│       ├── ingest/
│       │   ├── github/              # Octokit adapter, fakes
│       │   ├── normalize.js
│       │   └── dedupe.js
│       ├── store/
│       │   ├── journal.js
│       │   ├── snapshot.js
│       │   ├── lock.js
│       │   ├── paths.js
│       │   └── migrations/
│       ├── content/loader.js
│       ├── config/schema.js
│       ├── testing/                 # fake-engine, fake-github, fixtures hookup
│       └── util/                    # clock, rng, hash, dates
├── data/                            # A (content + schemas)
│   ├── monsters/ items/ achievements/ classes/ quests/
│   └── schemas/
├── scripts/validate.js              # A: Ajv + semantic checks
├── tests/
│   ├── unit/engine/**               # A
│   ├── unit/ui/**                   # B
│   ├── integration/**               # A
│   ├── e2e/**                       # B
│   ├── contract/**                  # BOTH
│   ├── fixtures/**                  # BOTH
│   └── golden/**                    # B
├── docs/                            # BOTH
├── .github/workflows/               # B
├── package.json / tsconfig.json / eslint.config.js / .prettierrc
└── README.md / CONTRIBUTING.md
```

---

## 4. Key runtime flows

### 4.1 Sync (the core pipeline)

```mermaid
sequenceDiagram
  participant U as User
  participant CLI
  participant E as Engine
  participant G as GitHub
  participant S as Store

  U->>CLI: commitquest sync
  CLI->>E: sync({onProgress})
  E->>S: withLock()
  E->>E: load config/content/state
  E->>E: resolve auth (env → keychain → gh)
  E->>G: getViewer()
  E->>G: listEvents(etag) (≤3 pages ×100)
  alt backfill needed
    E->>G: contributions(from,to) (≤1y window)
  end
  E->>E: normalize → activities (stable IDs)
  E->>S: dedupe against journal IDs
  E->>E: sort ascending (occurredAt, id)
  loop each new activity
    E->>E: localDate + streakAsOf(date)
    E->>E: base XP × event-time multiplier
    E->>E: battle (pr_merged, seeded)
    E->>E: achievements / quests / loot
  end
  E->>S: append activities, awards, battles, unlocks
  E->>S: fold → saveState (atomic)
  E->>S: unlock
  E-->>CLI: SyncResult + progress phases
  CLI-->>U: summary (or --json)
```

**Ordering rule:** process **chronologically** (`occurredAt` asc, tie-break `id`) so streaks, level-ups, and battles reflect history. REST returns newest-first; always sort.

**Transaction rule:** activities are appended before awards; a crash after append but before snapshot recovers by replaying the journal tail.

### 4.2 Read path

```mermaid
sequenceDiagram
  participant CLI
  participant E as Engine
  participant S as Store
  CLI->>E: getDashboard()
  E->>S: loadState()
  alt snapshot stale/corrupt
    E->>S: loadJournalTail(lastSeq)
    E->>E: replay tail (fold)
    E->>S: saveState()
  end
  E->>E: derive character/level/stats/class
  E-->>CLI: DashboardDTO
```

Reads are cheap: snapshot + derived calculations. No network.

### 4.3 Battle resolution (inside sync / on demand)

1. Trigger only for `pr_merged` with `coverage: event`.
2. Compute challenge score from lines/files/reviews/language diversity.
3. Select monster by tier (seeded by `prNodeId`).
4. Build player snapshot: level/XP as-of, rolling 30-day stats as-of, equipment/class as-of (from journal fold).
5. `seed = hash(prNodeId)`; run rounds with `mulberry32`.
6. Emit win/loss, XP bonus (if any), loot (seeded), achievement hooks.
7. Append exactly one `battle` entry per `prNodeId`.

**Historical battles are immutable.** Re-syncing or content changes do not rewrite them.

### 4.4 First-run / init

1. `--demo` → seed demo character offline; no auth.
2. Else resolve auth; fetch viewer.
3. Fetch 90-day backfill (default) + 30-day events; normalize.
4. Award legacy XP for aggregates (capped, labeled), event XP for detail.
5. Detect class (event coverage; provisional otherwise).
6. Create state, save, show welcome + dashboard.

### 4.5 Auth resolution

```
GITHUB_TOKEN ──► valid? ──yes──► use
   │ no
   ▼
OS keychain ───► use
   │ none
   ▼
gh auth token ─► use (if gh present)
   │ none
   ▼
CQ_AUTH_MISSING (hint: init/auth login/--demo)
```

- Scopes: public-only works with no scopes (rate-limited 60/hr). Authenticated 5,000/hr. Private needs `repo` (documented; not default).
- Token validated with `GET /user`; missing scopes surfaced by `doctor`.

---

## 5. Persistence & recovery

| Artifact | Writer | Recovery |
|---|---|---|
| `journal-YYYY-MM.jsonl` | append + flush | last valid newline; replay tail |
| `state.json` | atomic temp→rename | if invalid, rebuild from journal; keep `.bak` |
| `config.json` | atomic | if invalid, fall back to defaults + warn |
| `cache/github-etags.json` | atomic | safe to delete |
| `.lock` | create/remove | stale after 10 min (pid + timestamp) |

**Load algorithm**

1. Acquire lock (mutations) or read-only open.
2. Run migrations if `state.schemaVersion < SCHEMA_VERSION` (after backup).
3. If `state` missing but journal has entries → rebuild.
4. If `state.lastSeq < journal.maxSeq` → replay tail.
5. Validate snapshot (Zod); on failure rebuild.
6. Recompute derived values when `derivedFingerprint !== journal:<maxSeq>`.

**Compaction (v1 optional):** snapshot + keep journals; never truncate by default. Rotate monthly.

---

## 6. Error handling & failure modes

| Failure | Detection | Behavior | Exit |
|---|---|---|---|
| No token | auth resolution empty | hint init/auth/--demo | 3 |
| Bad/expired token | 401 | clear message, suggest re-login | 3 |
| Missing scopes | 403 + headers / GraphQL errors | list needed scopes | 3 |
| Rate limit | 403/429 + reset | show reset time, local progress safe | 4 |
| Network down | fetch error/timeout | retry (Octokit) then honest error | 4 |
| Partial GitHub response | pagination errors | award what succeeded, mark partial; resume next sync | 4/0 |
| Corrupt journal line | JSON parse | truncate at last valid line, log, continue | 0 (warn) |
| Corrupt snapshot | Zod/parse | rebuild from journal; back up bad file | 0 (warn) |
| Migration failure | thrown | abort, restore backup | 6 |
| Concurrent run | lock exists | "another instance" + stale hint | 1 |
| Content invalid | Ajv/semantic | file+path errors; refuse to run | 1 |
| Disk full/EPERM | fs error | actionable message; no partial snapshot | 6 |
| Clock skew | far-future/past events | clamp to now, warn (logged) | 0 |
| DST/timezone change | localDate mismatch | recompute future only; history immutable | 0 |
| Username rename | viewer differs from state | prompt/require `--username`; keep history | 1 |
| Private→public toggle | coverage change | never re-award history | 0 |
| Force-pushed/removed events | event IDs disappear | journal keeps history; no deletion | 0 |
| Ctrl+C mid-sync | SIGINT | restore terminal, release lock; journal tail safe | 130 |

**Error boundary:** only the CLI renders errors. The engine throws typed errors; Ink screens have an error boundary that restores the cursor/alt-screen.

---

## 7. Security & privacy

- **Tokens** never printed, logged, or stored in JSON. Redaction filter on all log/error paths.
- **Least privilege:** default public scope; private opt-in with explicit warning.
- **Transport:** HTTPS only; Octokit; no custom certificates.
- **No telemetry**, no analytics, no third-party calls.
- **Untrusted content:** `data/**` is data, never `eval`; IDs validated by slug regex (prevents path traversal); JSON size limits; Ajv strict.
- **Shell safety:** the only subprocess is `gh auth token` with fixed args (no interpolation); failures are non-fatal.
- **Filesystem:** data dir permissions; keychain preferred; `0600` fallback files; atomic writes.
- **Dependencies:** lockfile + `npm audit` in CI; minimal deps; no postinstall.
- **Export:** excludes tokens; `doctor --redact` for sharing.
- **Logs:** local, rotating, redacted; `--verbose` still redacts secrets.

---

## 8. Performance targets

| Scenario | Target |
|---|---|
| `commitquest --version` / help | < 150 ms cold |
| `profile`/`stats` warm (no Ink) | < 300 ms |
| `dashboard` interactive render | < 500 ms warm |
| Sync, public, 90-day backfill | < 5 s typical (network-bound) |
| Sync, incremental, no changes (ETag 304) | < 1 s |
| Memory | < 100 MB |
| Journal, 1 year active dev | < 50 MB |
| Render loop | ≤ 30 fps, capped |

**Techniques:** lazy-import Ink; ETag/conditional requests; cap pages; cache content registry; derive only what a screen needs; avoid re-reading the journal; stream nothing in JSON mode; batch achievements per sync; cap battle computation (one per merged PR).

---

## 9. Configuration precedence

```
CLI flag > env var > config.json > defaults
```

- `COMMITQUEST_DATA_DIR`, `COMMITQUEST_CONFIG_DIR`, `COMMITQUEST_ENGINE=fake`, `NO_COLOR`, `NO_ANIMATION`, `CI`.
- `GITHUB_TOKEN` is auth-only, never persisted.
- Config changes never alter history.

---

## 10. Packaging & distribution

- npm package; `bin: { "commitquest": "src/index.js" }` (optional `cq` alias only if free).
- `"type": "module"`, `"engines": { "node": ">=22" }`, `files` whitelist (`src`, `data`, `README`, license).
- No postinstall; no native builds required (keychain optional).
- `prepublishOnly`: lint + typecheck + tests + content validation.
- Publish with provenance; verify the package name on npm (fallback to a scope).
- Install paths: `npx commitquest`, global `npm i -g commitquest`.

---

## 11. CI/CD

```yaml
on: [push, pull_request]
jobs:
  quality:
    strategy: { matrix: { os: [ubuntu-latest, macos-latest, windows-latest], node: [22, 24] } }
    steps:
      - checkout
      - setup-node (cache npm)
      - npm ci
      - npm run lint
      - npm run typecheck        # tsc --noEmit (checkJs)
      - npm test                 # Ajv content + unit + integration
      - npm run test:coverage
  e2e:
    needs: quality
    steps: [ ..., "COMMITQUEST_ENGINE=fake npm run test:e2e" ]
```

- CI replaces today's `data/**`-only trigger (a documented bug).
- No secrets required for tests; GitHub calls are faked.
- Optional nightly: live smoke against a public account with `GITHUB_TOKEN` (manual).

---

## 12. Extensibility (post-v1)

- **Content packs:** drop JSON in `data/**` (monsters/items/quests); validated at load.
- **Plugins:** deferred; `ENGINE_API_VERSION` and the command registry leave room.
- **Themes:** token file swap for color/symbol sets.
- **Backends:** store interface isolates persistence; SQLite later if journals grow.
- **Web view:** render models are portable; a web UI could consume DTOs.

---

## 13. Architecture decisions recap

See `TECHNOLOGY_DECISIONS.md` (ADR-001…012): JS+JSDoc/Node 22, Commander, hybrid Ink, Octokit, event-sourced JSONL+snapshot, keychain-first auth, Zod+Ajv, `node:test`+DI, seeded RNG, explicit timezones, no telemetry, ESLint/Prettier.
