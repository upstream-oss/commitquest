# CommitQuest — CLI UX & Technology Research

> Phase 3 deliverable. Researches terminal UX, compares libraries, recommends a stack, and specifies the visual design system with mockups.
> Recommendations are **PROPOSALS** unless labelled verified.

---

## 1. Goals and constraints

**Goals**

- A terminal experience that feels like a **game**, not a log dump.
- **Scriptable**: every read command works with `--json`; mutations support `--dry-run`.
- **Graceful degradation**: works with no color, no Unicode, narrow widths, `TERM=dumb`, CI, screen readers, and pipes.
- **Two-person friendly**: deterministic render inputs, pure functions, snapshot-testable.
- **Cross-platform**: Windows (PowerShell/Windows Terminal/cmd), macOS, Linux.

**Non-goals (v1)**

- Full-screen mouse-driven app.
- Web/browser rendering.
- Pixel graphics/Braille art depending on font support.
- Real-time streaming of GitHub events.

**Verified platform facts**

- Windows Terminal and modern shells support ANSI + Unicode + 256/truecolor; legacy `cmd.exe` may not. Always provide fallbacks.
- `NO_COLOR` (https://no-color.org/) and `FORCE_COLOR` are de-facto standards; honor them.
- `CI`, `TERM=dumb`, and non-TTY `stdout` should disable animation/interactivity.

---

## 2. Streaming CLI vs full-screen TUI (decide first)

| Dimension | Streaming CLI (print + exit) | Full-screen TUI (alt-screen) | Hybrid (recommended) |
|---|---|---|---|
| Pipe/CI friendly | ✅ | ❌ | ✅ (plain mode) |
| Scriptable | ✅ | ❌ | ✅ (`--json`) |
| Game feel | ⚠️ | ✅ | ✅ (interactive mode) |
| Accessibility | ✅ | ⚠️ | ✅ (plain fallback) |
| Complexity | Low | High | Medium |
| Testing | Easy snapshots | Harder | Pure render core + Ink tests |

**Decision:** build a **hybrid**. A pure render-model layer produces panels as strings (used by `--plain`, `--json` data, and snapshots). Interactive commands (dashboard, battle, inventory, quests) use **Ink** to compose live, keyboard-driven screens. If `!process.stdout.isTTY` or `--plain`/`CI`/`TERM=dumb`, use the plain renderer. This preserves automation while allowing a rich game UI.

Rationale: the strongest comparable tools (gh-dash, lazygit) are TUI-first but also expose plain modes; the ecosystem guidance is "when in doubt, start streaming, then add interactive" (see references).

---

## 3. Library survey

### 3.1 Command parsing

| Library | Strengths | Weaknesses | Fit |
|---|---|---|---|
| **Commander** | Mature, tiny, great help/usage, nested commands, widely used, ESM support | Less type-first than some | ✅ **Recommended** |
| yargs | Powerful, localization, middleware | Heavier, more magic, help formatting can be verbose | Good alternative |
| oclif | Plugin architecture, enterprise, generated help | Heavy, opinionated, overkill for v1 | Future (plugins) |
| cac | Tiny, modern | Smaller ecosystem, fewer features | Too minimal |

**Recommendation:** **Commander** + a thin command registry so every command is authored consistently (same flags, `--json`, error mapping).

### 3.2 Interactive rendering / components

| Library | Model | Strengths | Weaknesses | Cross-platform | Maintenance | Fit |
|---|---|---|---|---|---|---|
| **Ink** | React reconciler, Yoga flexbox | Composition, `useInput`, re-render, testing (`ink-testing-library`), used by large CLIs | Pulls React/Yoga; full-screen semantics need care; can be overkill for simple output | ✅ | ✅ Active (v6.x) | ✅ **Recommended for game screens** |
| blessed | Imperative widgets | Rich widgets, tables, mouse | Original unmaintained; callback-heavy; stateful | ⚠️ | ❌ Stale | ❌ |
| neo-blessed / reblessed | Fork of blessed | Widgets/scroll/mouse | Fork maintenance risk | ⚠️ | ⚠️ Limited | ❌ for v1 |
| terminal-kit | Low-level + widgets | Powerful drawing, images | Large API, less declarative | ⚠️ | ⚠️ | Not needed |
| Pure ANSI + `log-update` | Manual | Zero UI framework, tiny | Rebuild layout/input ourselves | ✅ | ✅ (small libs) | ✅ for plain renderer |
| `@clack/prompts` | Prompt flows | Beautiful onboarding, select/multiselect, cancel handling | Linear flows, not persistent dashboards | ✅ | ✅ Active | ✅ **Recommended for onboarding/auth** |
| `@inquirer/prompts` / enquirer | Prompt flows | Mature, many prompt types | Less visually distinctive than clack | ✅ | ✅ | Alternative |
| `ora` | Spinner | Simple, reliable | Not a layout tool | ✅ | ✅ | ✅ sync progress (plain) |
| `boxen` | Boxes | Quick framing | Basic | ✅ | ✅ | Plain panels |
| `cli-table3` | Tables | Tables | Tables only | ✅ | ✅ | Plain lists |
| `chalk` | Color | De-facto, chainable, 256/truecolor | ESM-only (fine) | ✅ | ✅ | ✅ |
| `picocolors` | Color | Tiny | Fewer features | ✅ | ✅ | Alternative |
| `string-width` | Width | Correct CJK/emoji width | — | ✅ | ✅ | ✅ required |
| `is-unicode-supported` / `supports-color` / `terminal-size` | Capability detection | Small, focused | — | ✅ | ✅ | ✅ |

**Recommendation:**

- **Game screens:** Ink (dashboard, profile, battle, inventory, quests, achievements, sync).
- **Onboarding/auth:** `@clack/prompts` (fast to build, great cancel/validation UX). Accept the two-paradigm cost by keeping them in *separate command phases*; never mix Ink and clack in the same render loop.
- **Plain/`--json`:** a pure renderer using `chalk`, `boxen`, `cli-table3`, `string-width`; no Ink needed.
- **Animation:** Ink `useInterval`/state for battle frames; `ora`/`log-update` in plain mode. Always honor `--no-animation`.

> Why not blessed? Original is unmaintained and the forks carry risk; Ink is actively maintained, testable, and proven in large Node CLIs. Why not Ink-only? Piped/CI usage must remain clean and dependency-light.

### 3.3 Data/validation/storage/API

| Concern | Recommendation | Alternatives | Why |
|---|---|---|---|
| Runtime validation | **Zod** | Ajv (for JSON Schema content), valibot | Zod for app state/config/args; Ajv for authored content schemas |
| Content schema | **Ajv** (draft-07 already in `data/schemas`) | Zod-only | Existing schemas are JSON Schema; reuse them |
| GitHub API | **Octokit** (`@octokit/rest`, `@octokit/graphql`) + `@octokit/plugin-throttling` + `@octokit/plugin-retry` | Raw `fetch` (current) | Official, pagination, rate-limit handling, retries, typed endpoints |
| Storage | **Append-only JSONL ledger + atomic JSON snapshot** | SQLite (`better-sqlite3`) | Human-inspectable, no native build, crash-safe with atomic writes; SQLite later if scale demands |
| Atomic writes | `write-file-atomic` or `fs.rename` temp | `proper-lockfile` for concurrency | Avoid partial state |
| Paths | `env-paths` | `xdg-basedir` | Correct per-OS config/data dirs |
| Secrets | OS keychain (`@napi-rs/keyring` candidate; verify) + `GITHUB_TOKEN` + `gh auth token` | `keytar` (archived) | Never plaintext by default |
| Dates/timezones | `Intl` + explicit UTC math; `date-fns`/`date-fns-tz` if needed | Temporal (stage/availability varies) | Streaks must be timezone-correct |
| Testing | `node:test` + built-in coverage | Vitest | Already in repo direction (PR #24); zero-dep |
| UI testing | `ink-testing-library` | Snapshot strings | Verify frames |
| HTTP testing | DI fake clients + `nock`/MSW for contract tests | — | No network in unit tests |
| Lint/format | **ESLint flat config + Prettier** | Biome | Fix the missing-linter gap; broad editor support |

### 3.4 Version/runtime

- **Node:** target **≥22 LTS** (Node 18/20 are EOL by the 2026 timeline). Add `engines`.
- **Module system:** keep **ESM** (`"type": "module"`).
- **Types:** keep **JavaScript ESM + JSDoc + `checkJs`** for v1 to avoid a build step; Zod gives runtime safety. Revisit TypeScript after v1 if the team prefers. (See `TECHNOLOGY_DECISIONS.md`.)
- **Lockfile:** commit `package-lock.json`; use `npm ci` in CI.

---

## 4. Dependency budget (target)

Runtime (≤ ~12 direct): `commander`, `ink`, `react`, `@clack/prompts`, `chalk`, `string-width`, `boxen`, `cli-table3`, `ora`, `zod`, `ajv`, `octokit` (rest+graphql+throttling+retry), `env-paths`, `write-file-atomic`, `@napi-rs/keyring` (optional). Dev: `eslint`, `prettier`, `ink-testing-library`, `nock`/`msw`, coverage via Node.

**Rule:** every new dependency needs a one-paragraph justification in the PR and a note in `TECHNOLOGY_DECISIONS.md`. Prefer Node built-ins (`fetch`, `node:test`, `node:util`, `Intl`).

---

## 5. Design system

### 5.1 Identity

**Theme:** "Terminal Adventurer's Journal" — dark terminal background, parchment-gold accents, sharp runic glyphs, restrained color. Evokes an RPG character sheet/world map, not a SaaS dashboard. ASCII-first so it feels native to a terminal.

### 5.2 Color palette (truecolor with 256/16 fallbacks)

| Token | Truecolor | 256 fallback | Usage |
|---|---|---|---|
| `gold` | `#E6B450` | 179 | Titles, level, primary accent |
| `parchment` | `#E8E1CF` | 230 | Primary text |
| `muted` | `#8A8F98` | 245 | Secondary text, hints |
| `xp` | `#7BD88F` | 114 | XP/progress |
| `hp` | `#FF6B6B` | 203 | HP/danger |
| `mana` | `#6C9EF8` | 111 | INT/reviews |
| `crit` | `#F2C94C` | 220 | Crits, legendary |
| `rare` | `#BB6BD9` | 141 | Rare/epic |
| `success` | `#6FCF97` | 114 | Success |
| `warning` | `#F2C94C` | 220 | Warnings |
| `error` | `#EB5757` | 203 | Errors |

**Rules:** never rely on color alone — prefix with symbols/labels (`✓`, `!`, `✗`, rarity words). Honor `NO_COLOR`.

### 5.3 Symbols & ASCII fallbacks

| Meaning | Unicode | ASCII |
|---|---|---|
| Sword / battle | `⚔` | `!` |
| Skull / defeat | `☠` | `x` |
| Star / achievement | `★` | `*` |
| Diamond / item | `◆` | `o` |
| Heart / HP | `♥` | `+` |
| Check | `✓` | `[v]` |
| Cross | `✗` | `[x]` |
| Arrow / selected | `▶` | `>` |
| Bullet | `•` | `-` |
| Streak flame | `▲` | `^` |

Detect with `is-unicode-supported`; width via `string-width`.

### 5.4 Typography & spacing

- Monospace only; **no fake fonts**.
- Max content width **80** columns (readability), hard max terminal width; min **40**; below 40 → vertical compact mode.
- Spacing scale: 0/1/2 spaces; panel padding 1 column; section gap 1 blank line.
- Title casing for headings; sentence case for body; avoid ALL CAPS except the app name/level.
- Box style: single-line `┌─┐│└─┘` default; double-line `╔═╗` for the app title/welcome and major reveals; ASCII fallback `+ - |`.

### 5.5 Layout rules

- **Dashboard ≥80 cols:** two columns (character 55% / activity 45%).
- **40–79 cols:** stacked panels.
- **<40 cols:** single-column key/value, abbreviated bars, no side panels.
- Never overflow; truncate names with `…` using `string-width`, wrap flavor text.
- Every screen has: header (app + context), body, footer hints.
- Footer always shows `? help` and `q/esc back` where applicable.
- Interactive selection always visible (`▶`), never color-only.

### 5.6 Shared components

| Component | Description | Plain fallback |
|---|---|---|
| `Header` | App name, screen title, version/sync age | text line |
| `Panel` | Titled box with padding | `boxen` box |
| `StatBar` | Label, value, 10-cell bar, descriptor | `STR 24 [####------] commit volume` |
| `XpBar` | Level, current/next, percent | `Lv 9  2516/2700 [######----] 58%` |
| `Badge` | Rarity/buff/status chip | `[RARE]` / `Buff: Focused` |
| `List` | Selectable rows with `▶` | numbered list |
| `KeyValue` | Aligned label/value | `Name:   x` |
| `BattleLog` | Rounds, damage, crits | text lines |
| `Toast` | Achievement/loot popup | one-line notice |
| `EmptyState` | Friendly icon + message + action | text + command hint |
| `ErrorPanel` | What happened, why, fix, exit code | text |
| `Spinner` | Sync progress | `Syncing...` + counts |
| `Divider` | Section separator | `─` line |

### 5.7 Interaction conventions

- **Navigation:** arrows or `j/k`, `Enter` select, `Esc`/`q` back/quit, `?` help, `Tab` next panel.
- **Mouse:** optional, never required.
- **Destructive actions:** explicit confirm; `--yes` for scripts.
- **Interrupt:** `Ctrl+C` restores cursor/alt-screen and exits 130.
- **Loading:** show progress and what is being fetched; never a silent hang.
- **Errors:** human summary + cause + fix + `commitquest doctor` hint + exit code.
- **Reduced motion:** `--no-animation` / `NO_ANIMATION=1`; static battle log instead of frames.

### 5.8 State screens

- **Loading:** labeled spinner + phase ("Fetching events…", "Normalizing…", "Awarding XP…").
- **Empty:** "No battles yet. Merge a PR to summon your first monster." + next command.
- **Error:** actionable, never a raw stack trace unless `--verbose`.
- **Success:** confirmation + what changed + next step.

---

## 6. Mockups

> Widths assume 78 columns. Unicode shown; ASCII fallback swaps glyphs and box style.

### 6.1 First-run welcome

```
╔══════════════════════════════════════════════════════════════╗
║  COMMITQUEST                                        v0.1.0   ║
║  An RPG powered by your real GitHub activity                   ║
╠══════════════════════════════════════════════════════════════╣
║                                                              ║
║      ⚔  You wake in a dark repository.                       ║
║         A README glows on the floor.                         ║
║         Somewhere, a Null Pointer Phantom stirs.             ║
║                                                              ║
║      ▶ Begin                                                  ║
║        Use demo character (no GitHub)                         ║
║        Read the manual                                        ║
║                                                              ║
╠══════════════════════════════════════════════════════════════╣
║  [↑↓] move   [Enter] select   [q] quit   [?] help            ║
╚══════════════════════════════════════════════════════════════╝
```

### 6.2 Main dashboard

```
┌─ COMMITQUEST ──────────────────────── parthdagia05 ── Lv 9 ──┐
│                                                              │
│  Full Stack Ranger            XP  2516 / 2700               │
│  [############------------------] 58%                        │
│                                                              │
│  STR  24  [########--]  commit volume                        │
│  INT  18  [######----]  reviews given                        │
│  DEX  31  [##########]  streak length                        │
│  CON  15  [#####-----]  repo diversity                       │
│                                                              │
│  ▲ Streak 9 days (1.45x)     Buff: Focused (9d)             │
│  ◆ Equipped: Coffee of Infinite Focus, Debugger's Lens      │
├─ LAST BATTLE ────────────────────────────────────────────────┤
│  ⚔ Defeated Null Pointer Phantom  (+50 XP, Debugger's Lens)  │
├─ NEXT QUESTS ────────────────────────────────────────────────┤
│  ▶ Review 1 pull request                    0/1   +25 XP     │
│    Merge 3 pull requests                    1/3  +150 XP     │
│    Keep a 7-day streak (2 days left)               +75 XP     │
├──────────────────────────────────────────────────────────────┤
│  [s] sync  [p] profile  [i] inventory  [q]uit  [?] help      │
└──────────────────────────────────────────────────────────────┘
```

### 6.3 Character profile

```
╔═ CHARACTER — parthdagia05 ═══════════════════════════════════╗
║  Class: Full Stack Ranger (evolved 12d ago)                ║
║  Level 9   XP 2,516 / 2,700   [##########--------] 58%      ║
╠═ STATS ══════════════════════════════════════════════════════╣
║  STR 24   base 22 + class 2          INT 18   base 18       ║
║  DEX 31   base 26 + buff 5           CON 15   base 15       ║
╠═ PROGRESSION ════════════════════════════════════════════════╣
║  Season: Autumn 2026 (since 2026-09-01)                     ║
║  Streak 9d (best 21d)   Repos 7   Reviews 34   Merged 12    ║
╠═ ACHIEVEMENTS (7/24) ════════════════════════════════════════╣
║  ★ First Blood  ★ Reviewer  ★ Polyglot  ★ Streak Master      ║
╚══════════════════════════════════════════════════════════════╝
```

### 6.4 Battle screen (interactive frame; plain mode prints all rounds)

```
┌─ BOSS ENCOUNTER — Merge Conflict Dragon ──────────────────────┐
│  PR #482  "Refactor auth pipeline"   +312 −88  12 files      │
│  Challenge 78/100 → HARD                                      │
│                                                              │
│  YOU  ♥ 112/120   ATK 27  DEF 8  CRIT 12%                     │
│  FOE  ♥ 150/150   ATK 20  DEF 6                               │
│                                                              │
│  Round 1  ⚔ You strike for 22.  Dragon bites for 14.        │
│  Round 2  ✦ CRIT! You strike for 38.  Dragon misses.         │
│  Round 3  ⚔ You strike for 21.  Dragon breathes fire: 18.   │
│  ...                                                         │
│                                                              │
│  ▶ Continue        Show full log        Flee (no penalty)    │
├──────────────────────────────────────────────────────────────┤
│  [Enter] next   [l] log   [f] flee   [?] help                │
└──────────────────────────────────────────────────────────────┘
```

### 6.5 Inventory

```
┌─ INVENTORY (5 / 20) ─────────────── 5 slots ─────────────────┐
│  Slot      Item                          Rarity    Bonus     │
│  weapon    Coffee of Infinite Focus      RARE      +5 DEX    │
│  offhand   Debugger's Lens               UNCOMMON  +5 INT    │
│  head      —                             —         —         │
│  body      —                             —         —         │
│  trinket   —                             —         —         │
├──────────────────────────────────────────────────────────────┤
│  ▶ Coffee of Infinite Focus  (equipped)                      │
│    Debugger's Lens           (equipped)                      │
│    CI Shield                 (unequipped)                    │
│    Rubber Duck of Wisdom     (unequipped)                    │
├──────────────────────────────────────────────────────────────┤
│  [e] equip   [u] unequip   [Enter] inspect   [esc] back      │
└──────────────────────────────────────────────────────────────┘
```

### 6.6 Quests

```
┌─ QUEST BOARD ─────────────────────────── 2026-12-05 ─────────┐
│  DAILY                                                        │
│  ▶ Push 1 commit                              1/1  ✓ +10 XP  │
│    Review 1 pull request                      0/1    +25 XP  │
│    Close 1 issue                              0/1    +20 XP  │
│  WEEKLY                                                       │
│    Merge 3 pull requests                      1/3   +150 XP  │
│    Review 5 pull requests                     2/5   +100 XP  │
│    Contribute to 3 repositories               2/3    +75 XP  │
│  STORY                                                        │
│    Quest: "Fix flaky CI" (#318, opened by you)  0/1  +200 XP │
├──────────────────────────────────────────────────────────────┤
│  [↑↓] select   [c] claim   [Enter] details   [esc] back      │
└──────────────────────────────────────────────────────────────┘
```

### 6.7 Achievements

```
┌─ ACHIEVEMENTS — 7 / 24 ──────────────────────────────────────┐
│  ★ First Blood          Push your first commit          +50  │
│  ★ Reviewer             Give 10 reviews                 +150 │
│  ★ Polyglot             Touch 5 languages               +200 │
│  ★ Streak Master        30-day commit streak            +500 │
│  ☆ Boss Slayer          10 boss victories               +300 │
│  ☆ Completionist        Defeat every easy monster       +250 │
│                                                              │
│  7 unlocked · 17 locked · 2 hidden                           │
├──────────────────────────────────────────────────────────────┤
│  [Enter] details   [f] filter   [esc] back   [?] help        │
└──────────────────────────────────────────────────────────────┘
```

### 6.8 Sync progress

```
┌─ SYNC ───────────────────────────────────────────────────────┐
│  ⠹ Fetching contributions (2026-09-06 → 2026-12-05)          │
│  ──────────────────────────────────────────────  62%         │
│  Events: 1,284   New: 37   Duplicates skipped: 1,247         │
│  Coverage: public · 90-day backfill · GraphQL + REST         │
│                                                              │
│  [esc] cancel (safe)   [v] verbose                           │
└──────────────────────────────────────────────────────────────┘
```

### 6.9 Error & recovery

```
┌─ ! GITHUB RATE LIMIT ────────────────────────────────────────┐
│  Could not sync: authenticated limit exhausted.              │
│  Resets at 14:32 (in 7m).                                    │
│                                                              │
│  Your local progress is safe. Last sync 12m ago.             │
│                                                              │
│  Try:                                                        │
│    • wait until reset, then run `commitquest sync`           │
│    • set GITHUB_TOKEN for 5,000 req/hr                       │
│    • `commitquest doctor` to check auth                      │
│                                                              │
│  Exit code: 4                                                │
└──────────────────────────────────────────────────────────────┘
```

### 6.10 Narrow terminal (40 cols)

```
┌─ COMMITQUEST ─────────────┐
│ parthdagia05   Lv 9       │
│ Full Stack Ranger         │
│ XP 2516/2700              │
│ [######----] 58%          │
│ STR 24  INT 18            │
│ DEX 31  CON 15            │
│ ▲ Streak 9d (1.45x)       │
│ ◆ Coffee of Infinite...   │
│ ⚔ Null Pointer Phantom    │
│ ▶ Review 1 PR      +25    │
│ [s]ync [p]rofile [?]help  │
└───────────────────────────┘
```

---

## 7. Non-interactive / scripting contract

- `--json` returns a stable envelope and **no ANSI**:
  ```json
  { "ok": true, "data": { }, "meta": { "version": "0.1.0", "coverage": { } }, "error": null }
  ```
- Errors: `{ "ok": false, "data": null, "error": { "code": "RATE_LIMIT", "message": "...", "hint": "...", "exitCode": 4 } }`.
- `--plain` returns human text without boxes/animation (still readable).
- `--no-color`, `NO_COLOR`, `TERM=dumb`, non-TTY: auto-disable color/animation/interaction.
- Exit codes are stable (see `MODULE_CONTRACTS.md §Errors`).
- Never prompt when `!isTTY` unless `--interactive` is passed.
- Never print tokens; redact in `--verbose` and logs.

---

## 8. Testing the UI

- **Pure render models** are unit-tested and snapshot-tested per width/color mode.
- **Ink** screens tested with `ink-testing-library` (assert text, key handling).
- **Golden files** for: welcome, dashboard (80 and 40 cols), profile, inventory empty/full, quests, achievements, battle win/loss, sync, error.
- **Capability matrix** tests: color on/off, unicode on/off, width 40/80/120.
- No flaky timing: inject clock and disable animation in tests.

---

## 9. Recommendations summary

1. **Hybrid rendering:** Commander → command → (interactive? Ink : pure renderer).
2. **Onboarding:** `@clack/prompts`; **game screens:** Ink; **plain:** custom renderers + chalk/boxen/table.
3. **Design system first:** tokens, components, layout rules, footer hints, graceful degradation.
4. **Scriptability is a feature**, not an afterthought: `--json`, `--plain`, stable exit codes.
5. **Accessibility:** no color-only meaning; `NO_COLOR`; `--no-animation`; screen-reader-friendly plain mode.
6. **Performance:** cap redraws, avoid alt-screen for one-shot commands, restore terminal on exit.

---

## 10. References

- Ink: https://github.com/vadimdemedes/ink · https://github.com/vadimdemedes/ink#readme
- Ink UI components: https://github.com/vadimdemedes/ink-ui
- ink-testing-library: https://github.com/vadimdemedes/ink-testing-library
- Commander: https://github.com/tj/commander.js
- yargs: https://github.com/yargs/yargs
- oclif: https://oclif.io/
- clack: https://github.com/bombshell-dev/clack
- ora: https://github.com/sindresorhus/ora
- boxen: https://github.com/sindresorhus/boxen
- cli-table3: https://github.com/cli-table/cli-table3
- chalk: https://github.com/chalk/chalk
- string-width: https://github.com/sindresorhus/string-width
- is-unicode-supported: https://github.com/sindresorhus/is-unicode-supported
- supports-color: https://github.com/chalk/supports-color
- terminal-size: https://github.com/sindresorhus/terminal-size
- NO_COLOR: https://no-color.org/
- blessed (unmaintained): https://github.com/chjj/blessed
- neo-blessed: https://github.com/embarklabs/neo-blessed
- terminal-kit: https://github.com/cronvel/terminal-kit
- Octokit: https://github.com/octokit/octokit.js · https://github.com/octokit/plugin-throttling.js · https://github.com/octokit/plugin-retry.js
- Zod: https://github.com/colinhacks/zod
- Ajv: https://ajv.js.org/
- env-paths: https://github.com/sindresorhus/env-paths
- write-file-atomic: https://github.com/npm/write-file-atomic
- `node:test`: https://nodejs.org/api/test.html
- Bubble Tea / Lip Gloss: https://github.com/charmbracelet/bubbletea · https://github.com/charmbracelet/lipgloss
- gh-dash: https://github.com/dlvhdr/gh-dash
- lazygit: https://github.com/jesseduffield/lazygit
- TUI ecosystem comparison (2026): https://melker.sh/reference/agent_docs/tui-comparison.md
