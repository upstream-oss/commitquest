# CommitQuest — Testing Strategy

> Phase 5 deliverable. What we test, at which level, with which tools, and the gates that protect correctness, determinism, and UX.

---

## 1. Goals

1. **Prove correctness** of XP, levels, streaks, stats, classes, battles, quests, loot, and idempotency.
2. **Prove safety** of auth, persistence, migrations, and recovery.
3. **Protect the seam** so engine and CLI can merge independently.
4. **Protect the UX** across widths, color/Unicode modes, and platforms.
5. **Stay fast and deterministic**: no network, no real clock, no unseeded randomness in tests.

**Non-goals:** exhaustive GitHub API testing (we fake it), load testing at scale, visual pixel testing.

---

## 2. Test pyramid

```
        ┌─────────────────────────┐
        │ E2E (few, slow)         │  CLI subprocess, fake engine, exit codes, JSON
        ├─────────────────────────┤
        │ Integration (medium)    │  store/journal, sync w/ fake GitHub, migrations, recovery
        ├─────────────────────────┤
        │ Contract (medium)       │  same suite vs. real + fake engine
        ├─────────────────────────┤
        │ UI / golden (medium)    │  render models, Ink frames, width/color matrix
        ├─────────────────────────┤
        │ Unit (many, fast)       │  pure domain, parsers, formatters
        └─────────────────────────┘
```

| Level | Target count | Runtime budget |
|---|---|---|
| Unit | 250+ assertions | < 2 s |
| Contract | ~1 suite × 2 engines | < 2 s |
| Integration | 40–60 tests | < 10 s |
| UI/golden | 30–50 snapshots | < 5 s |
| E2E | 8–12 flows | < 30 s |
| Total (PR) | — | < 60 s locally |

---

## 3. Tooling

| Need | Tool |
|---|---|
| Runner/assertions | **`node:test` + `node:assert/strict`** |
| Coverage | Node built-in (`--experimental-test-coverage`) or `c8` |
| Spies/mocks | `node:test` `mock` |
| HTTP contract | `nock` or MSW (dev-only) |
| Ink | `ink-testing-library` |
| Property-based (optional) | `fast-check` |
| Fixtures/schemas | Zod (DTO assertions) + Ajv (content) |
| Temp dirs | `fs.mkdtemp` + `node:os.tmpdir` |

No test framework config beyond npm scripts. All tests ESM.

---

## 4. Unit tests (engine domain — Person A)

**Rules:** pure functions only; no `fs`, no network, no `Date.now()`, no `Math.random()`. Pass `clock`/`rng` explicitly.

| Area | Cases |
|---|---|
| `level.js` | boundaries 0/99/100/282/283/3637; multi-level jump; `intoLevel`/percent |
| `xp.js` | every activity type; caps; multiplier rounding; item bonus; exclusion filters |
| `streak.js` | consecutive, gap, today-not-yet-active grace, DST, timezone boundaries, longest |
| `stats.js` | formula values, caps, bonus composition, `explain` inputs |
| `class.js` | each class fixture, tie-break, fallback, stability rule, provisional |
| `combat.js` | challenge thresholds, seeded determinism, crit/variance bounds, tie-break, max rounds |
| `loot.js` | seeded drops, unique skip, rarity mapping |
| `quests.js` | period keys (day/ISO week), progress, expiry, claim idempotency |
| `achievements.js` | each trigger, once-only, hidden masking |
| `inventory.js` | equip/swap/unequip, slot validation, stat recompute |
| `normalize.js` | each event kind, bot/merge filters, commit attribution, stable IDs |
| `dates.js` | IANA conversions, UTC↔local date, month/week edges |
| `hash.js` / `rng.js` | known vectors; mulberry32 reproducibility |

**Style:** table-driven (`for (const c of cases) test(c.name, ...)`), one behavior per test, explicit expected integers.

**Property tests (optional):**
- XP never negative; level never decreases for increasing XP.
- `levelFromXp(totalXpForLevel(L)) === L` for L in 1..100.
- Battle replay with the same seed/inputs is identical.
- Streak multiplier is monotonic and capped.
- Sorting activities by `(occurredAt,id)` is stable/deterministic.

---

## 5. Contract tests (shared — both)

One suite (`tests/contract/engine.contract.test.js`) run against **real** and **fake** engines.

```js
// pseudocode
for (const make of [makeRealEngine, makeFakeEngine]) {
  describe(make.name, () => {
    test('all methods exist', ...);
    test('uninitialized reads throw CQ_NOT_INITIALIZED', ...);
    test('init demo returns valid DTOs', ...);
    test('sync is idempotent', ...);
    test('claim/equip idempotency + conflicts', ...);
    test('DTOs match shared schemas', ...);
    test('error codes map to exit codes', ...);
    test('lock contention throws CQ_LOCKED', ...);
  });
}
```

**Assertions:** method presence, DTO schema validity, error taxonomy, uninitialized behavior, empty states, mutation idempotency, no `undefined` in JSON, serializability (`JSON.parse(JSON.stringify(dto))` deep-equals).

**Rule:** a new engine method is not done until both engines pass the suite.

---

## 6. Integration tests (Person A)

Use temp data dirs, injected clock/rng, fake GitHub with recorded fixtures.

| Area | Cases |
|---|---|
| Journal | append/replay, duplicate IDs skipped, partial tail truncated, seq monotonic, monthly rotation |
| Snapshot | atomic write, backup, corrupt snapshot rebuild, stale fingerprint recompute |
| Lock | concurrent acquire, stale lock reclaim, release on error |
| Config | defaults, invalid values, unknown keys, env override precedence |
| Content | valid load, duplicate IDs, bad refs, missing files, legacy normalization |
| Sync | pagination, ETag 304, normalize/dedupe, chronological awards, backfill exclusion of event days |
| Migrations | v0 fixture → v1, backup created, failure aborts, idempotent re-run |
| Recovery | kill between journal append and snapshot → replay; corrupt line → truncate; disk error surfaces |
| Auth | env/keychain/gh precedence, missing/invalid token mapping (no real network) |
| Doctor | each check pass/fail; redaction; `--repair` |
| Timezones | same events under `Asia/Kolkata`/`America/Los_Angeles`/`UTC` produce expected local days |

**Fixture replay:** sanitized JSON of raw GitHub responses (no tokens/PII), loaded through the fake client; asserts normalized activities + awards.

---

## 7. UI tests (Person B)

### 7.1 Pure render models

- `buildDashboardView`, `buildProfileView`, `buildBattleView`, etc. are pure: given DTO + options → plain view object.
- Test content (labels, values, hints), not ANSI.
- Cases: empty, minimal, rich, long strings, narrow width, no Unicode.

### 7.2 Plain renderer snapshots

Golden files under `tests/golden/plain/<screen>/<variant>.txt`:
- width: 40, 80, 120
- color: on/off
- unicode: on/off
- animation: on/off (static expected)

Normalize line endings (`\r\n` → `\n`) and timestamps before compare. Use an `UPDATE_GOLDENS=1` mode reviewed in PRs.

### 7.3 Ink screens

`ink-testing-library`:
- renders expected text for fixtures;
- key handling (`j/k`, arrows, Enter, Esc/q, `?`);
- selection/scroll bounds;
- no crash on tiny width;
- unmount restores state (cursor/alt-screen in subprocess e2e).

### 7.4 Capability matrix

| Dimension | Values |
|---|---|
| Width | 40, 80, 120 |
| Color | truecolor, 256, none (`NO_COLOR`) |
| Unicode | on, off (`TERM=dumb`, `--no-unicode`) |
| TTY | true, false (pipe) |
| Animation | on, `--no-animation` |

Assert: no color-only meaning, no overflow, footer hints present, no ANSI in `--json`/pipes.

---

## 8. E2E tests (Person B)

Run the real CLI as a subprocess with `COMMITQUEST_ENGINE=fake` and isolated dirs. No network.

| Flow | Assertions |
|---|---|
| `init --demo` | exit 0, state created, dashboard renders |
| `sync` twice | second `newActivities: 0`; stable totals |
| `profile/stats/status --json` | envelope schema, `ok:true`, no ANSI |
| `dashboard --plain` at 40/80 | golden text, exit 0 |
| `quests claim` | once succeeds; second → conflict code |
| `inventory equip/unequip` | stats change; invalid slot error |
| `battles <id>` | deterministic JSON (minus timestamps) |
| `doctor --json` | checks present; redacted |
| no token | exit 3, `CQ_AUTH_MISSING`, hint |
| rate-limit injection | exit 4, reset shown, data intact |
| non-TTY | no prompts, no ANSI, stable output |
| Ctrl+C mid-sync | exit 130, journal consistent |

Capture stdout/stderr/exit code; assert exit codes from the table, not strings alone.

---

## 9. Determinism & time

- Inject `clock` (ISO now) and `rng` (seed) everywhere.
- `hash`/`mulberry32` have known-vector tests.
- Battle golden: same fixture → byte-identical JSON except `occurredAt`/`awardedAt`/`runId`; normalize those.
- Timezone tests pass explicit IANA zones; never depend on the host zone.
- No sleeping; use fake timers or injected clock for spinners/progress (or disable animation).

---

## 10. Network & fixtures

- Unit/integration/PR CI: **no network**.
- Fake GitHub client returns sanitized fixtures.
- Record fixtures with a script that strips tokens, emails, private repo names (replace with `acme/*`), and avatars.
- Fixture sets: empty, single event, paginated, 304, PR merged, review, issue, backfill calendar, aggregate totals, error (401/403/429/500), malformed.
- Optional `nock` contract tests assert request paths/headers (ETag, API version) without real calls.
- Weekly sandbox smoke is **manual/nightly**, never a required PR check.

---

## 11. Security tests

| Test | Expectation |
|---|---|
| Token redaction | token string never in stdout/stderr/log/JSON/error |
| `--verbose` | still redacted |
| Malformed content ID (`../../etc`) | rejected by slug validation |
| Unknown config key / secret in config | rejected |
| `--json` error | no stack traces, no token, stable shape |
| Doctor `--redact` | private repo names/paths removed |
| Export | no secrets |
| Huge/malformed JSON line | bounded, no crash, truncate/recover |
| Subprocess args | `gh auth token` invoked without interpolation |

---

## 12. Performance tests

- Benchmarks (not assertions in PR CI; track + threshold in nightly):
  - cold `--version`/help < 150 ms
  - warm `profile --json` < 300 ms
  - dashboard render < 500 ms
  - journal replay 10k entries < 100 ms
  - sync 90-day fixture < 2 s (excluding network)
- Memory ceiling on a 1-year fixture.
- Guard against accidental Ink import in JSON/plain paths (assert module graph or timing).

---

## 13. Coverage & gates

| Gate | Threshold |
|---|---|
| Domain (`src/engine/domain/**`) | ≥ 85% lines/branches |
| Engine overall | ≥ 75% |
| UI render models | ≥ 80% |
| Overall | ≥ 70% |
| Contract suite | 100% method coverage |
| Content validation | 100% of `data/**` |

Coverage is a **floor**, not a goal; critical paths (idempotency, auth, migrations, recovery) require explicit tests regardless of %.

**PR gate:** lint + typecheck + validate + unit + integration + contract + e2e(fake) + coverage thresholds.

---

## 14. Flaky-test policy

- No retries in CI. A flaky test is a bug; fix or delete with justification.
- No real time/network/randomness in required tests.
- Sort any set/dir iteration before asserting.
- Normalize paths (`\` → `/`), line endings, and timing fields.
- Quarantine only with an issue + owner + 3-day SLA; never silently skip.

---

## 15. Test data management

- Fixtures are versioned, sanitized, schema-validated.
- Generated fixtures (e.g., 1000 events) are built in code with a seed, not committed huge files.
- Temp dirs per test (`mkdtemp`), cleaned in `after`; `COMMITQUEST_DATA_DIR`/`CONFIG_DIR` overrides.
- Golden files reviewed like code; updates require a rationale.

---

## 16. Traceability (PRD → tests)

| Requirement group | Primary tests |
|---|---|
| FR-AUTH | integration auth precedence; e2e no-token; security redaction |
| FR-INIT | e2e init/demo; integration resume |
| FR-SYNC | integration pagination/ETag/dedupe/chronology; e2e twice; recovery |
| FR-XP/LEVEL | unit boundaries/caps; integration awards; rebuild equality |
| FR-STREAK/CLASS | unit timezone/stability; integration fixtures |
| FR-BATTLE | unit seeded combat; contract; e2e deterministic JSON |
| FR-ITEM/EQUIP | unit inventory; e2e equip; contract mutations |
| FR-QUEST/ACH | unit periods/once-only; e2e claim conflict |
| FR-UI | render-model tests; golden matrix; Ink tests |
| FR-JSON/ERR | e2e envelope/exit codes; contract errors |
| FR-DOC/CFG | integration doctor/config; e2e redaction |
| Content | Ajv + semantic suite; migration fixtures |
| NFR performance | benchmarks nightly |
| NFR a11y | capability matrix; manual screen-reader pass |

---

## 17. Manual QA checklist (RC)

- [ ] Fresh install from tarball on Windows/macOS/Linux.
- [ ] `init --demo` offline; `dashboard` at 40/80/120; `NO_COLOR`; `TERM=dumb`; cmd.exe.
- [ ] Real sandbox: init → sync → twice → dashboard → doctor → export.
- [ ] Kill mid-sync; restart; no duplicates.
- [ ] Corrupt snapshot; `doctor --repair`.
- [ ] `--json` piped to `jq`; exit codes.
- [ ] Keychain login/logout (per OS); env fallback; `gh` fallback if installed.
- [ ] Rate-limit simulation; network offline.
- [ ] Screen reader with `--plain`; no color-only states.
- [ ] tmux/screen resizing; Unicode on/off.
- [ ] `npm pack` contents; no secrets/tests.

---

## 18. What we intentionally do not test

- GitHub's own API behavior (we mock it; sandbox smoke covers integration).
- Exact Ink pixel layout across every terminal emulator.
- Third-party library internals.
- Subjective fun/balance (reviewed by humans).

---

## 19. Example skeletons

```js
// tests/unit/engine/level.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { totalXpForLevel, levelFromXp } from '../../../src/engine/domain/level.js';

test('level boundaries', () => {
  assert.equal(totalXpForLevel(1), 0);
  assert.equal(totalXpForLevel(2), 100);
  assert.equal(totalXpForLevel(3), 283);
  assert.equal(totalXpForLevel(12), 3637);
  assert.equal(levelFromXp(282), 2);
  assert.equal(levelFromXp(283), 3);
});
```

```js
// tests/integration/sync.idempotency.test.js
test('second sync awards nothing', async () => {
  const engine = await makeEngine({ fixture: 'mixed-events', clock: fixedClock('2026-12-05T10:00:00Z') });
  await engine.init({ demo: false });
  const first = await engine.sync();
  const second = await engine.sync();
  assert.ok(first.newActivities > 0);
  assert.equal(second.newActivities, 0);
  assert.equal(second.xpAwarded, 0);
  assert.deepEqual(second.character.xp, first.character.xp);
});
```

```js
// tests/e2e/json.test.js
test('profile --json is a clean envelope', async () => {
  const r = await runCli(['profile', '--json'], { env: { COMMITQUEST_ENGINE: 'fake' } });
  assert.equal(r.code, 0);
  assert.equal(r.stdout.includes('\u001b['), false);
  const body = JSON.parse(r.stdout);
  assert.equal(body.ok, true);
  assert.equal(typeof body.data.level, 'number');
});
```

---

## 20. Definition of done for testing

- New behavior has a test at the lowest sufficient level.
- Domain changes have boundary + property tests where relevant.
- Seam changes update both contract engines.
- UI changes update goldens (reviewed) and the capability matrix.
- No network/time/randomness in required tests.
- Coverage gates pass; no quarantined tests without an issue.
