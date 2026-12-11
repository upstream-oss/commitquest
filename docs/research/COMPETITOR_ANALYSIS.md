# CommitQuest — Competitor & Comparable Product Analysis

> Phase 2 deliverable. Profiles adjacent products, extracts concrete lessons, and positions CommitQuest.
> Links are listed per product. This is analysis, not a claim that any feature is already implemented in CommitQuest.

---

## 1. How to read this

We are **not** first to market with "GitHub + game" or "developer TUI". We should deliberately borrow interaction patterns and avoid known failure modes. The matrix at the end summarizes the gap.

Legend: **Direct** = same job (GitHub activity → progression), **Adjacent** = same audience/context, **Reference** = UX/technical inspiration only.

---

## 2. Profiles

### 2.1 GitHub contribution graph (Direct, platform feature)

- **What:** The green squares, contribution counts, streaks, and profile README stats.
- **Strengths:** Zero setup, universally understood, socially visible, inherently trustworthy ("real" data).
- **Weaknesses:** Binary/volume-oriented (commits count, quality doesn't), no narrative, no progression fantasy, private contributions can be hidden, timezone quirks, not interactive.
- **Lessons for CommitQuest:**
  - **Do** make the graph feel alive (streak, calendar heatmap in the dashboard).
  - **Do** be transparent about coverage and timezone.
  - **Don't** reduce the game to "more commits = better"; weight reviews/PRs/issues.
- **Link:** https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-github-profile/managing-contribution-settings-on-your-profile/viewing-contributions-on-your-profile

### 2.2 GitHub CLI (`gh`) (Adjacent)

- **What:** Official scriptable GitHub CLI with auth, PRs, issues, actions, extensions.
- **Strengths:** Trusted auth (`gh auth login`), excellent help, JSON output, extensions, cross-platform, idempotent.
- **Weaknesses:** Utilitarian; no game layer; output is plain.
- **Lessons:**
  - **Do** support `gh auth token` as an auth source (zero-storage) and mimic `gh`'s `--json` conventions.
  - **Do** keep commands scriptable and exit codes meaningful.
  - **Don't** fight `gh`; complement it (CommitQuest reads activity; `gh` performs actions).
- **Links:** https://cli.github.com/ · https://github.com/cli/cli

### 2.3 gh-dash (Adjacent, TUI)

- **What:** A rich terminal UI for GitHub PRs/issues, built on Bubble Tea + Lip Gloss.
- **Strengths:** Keyboard-first, vim keys, configurable YAML, custom actions, strong visual identity; proves developers want GitHub dashboards in the terminal.
- **Weaknesses:** Go-based (different stack), focuses on PR workflow rather than progression; requires `gh`.
- **Lessons:**
  - **Do** ship a keyboard-first dashboard, config file, and a clear visual theme.
  - **Do** offer a "launch from anywhere" command and sensible defaults.
  - **Don't** require a full-screen TUI to be useful — always offer plain output.
- **Links:** https://github.com/dlvhdr/gh-dash · https://www.gh-dash.dev/

### 2.4 lazygit (Adjacent, TUI)

- **What:** Terminal UI for git with panes, keybindings, context-aware actions.
- **Strengths:** Discoverable footers, strong keybindings, fast, handles complex workflows; huge adoption.
- **Weaknesses:** Steep conceptual surface; git-specific; no progression.
- **Lessons:**
  - **Do** use persistent footer hints and `?` help.
  - **Do** make every screen reachable with j/k/arrows and Esc.
  - **Don't** hide destructive actions behind unlabeled keys.
- **Link:** https://github.com/jesseduffield/lazygit

### 2.5 Charm tooling (Reference, TUI/UX)

- **What:** Go libraries/tools (Bubble Tea, Lip Gloss, Gum, Glow, VHS) that define modern terminal aesthetics.
- **Strengths:** Beautiful gradients, spacing, accessibility-conscious defaults; strong brand.
- **Weaknesses:** Go ecosystem; not directly reusable in Node.
- **Lessons:**
  - **Do** invest in a **design system** (palette, spacing, components), not ad-hoc output.
  - **Do** degrade gracefully when color/unicode is unavailable.
  - **Don't** copy the exact look; CommitQuest needs its own identity (fantasy RPG, not generic pastel).
- **Links:** https://charm.sh/ · https://github.com/charmbracelet/bubbletea · https://github.com/charmbracelet/lipgloss

### 2.6 WakaTime / code-time trackers (Adjacent)

- **What:** Automatic coding-time analytics with dashboards and leaderboards.
- **Strengths:** Zero-input tracking; compelling metrics; integrations.
- **Weaknesses:** Time ≠ impact; can create anxiety; leaderboards reward hours; privacy concerns.
- **Lessons:**
  - **Do** emphasize zero-input and personal insight.
  - **Don't** rank by raw hours/volume publicly; if leaderboards come later, normalize and make them opt-in.
- **Link:** https://wakatime.com/

### 2.7 Duolingo (Reference, habit/streak)

- **What:** Language learning with streaks, quests, leagues, notifications.
- **Strengths:** Best-in-class habit loop, streak freezes, gentle re-engagement, celebratory animations.
- **Weaknesses:** Can feel manipulative; notification fatigue; leagues create anxiety.
- **Lessons:**
  - **Do** use streaks with grace/freeze, daily quests, celebratory micro-moments.
  - **Don't** guilt-trip or spam notifications; make reminders opt-in and quiet.
- **Link:** https://blog.duolingo.com/how-duolingo-streak-builds-habit/

### 2.8 Habitica (Direct-ish, gamified habits)

- **What:** RPG-style habit tracker with avatars, parties, quests, gear.
- **Strengths:** Deep RPG metaphor (classes, pets, gear, parties), strong community, explicit task→reward mapping.
- **Weaknesses:** Manual task entry (not zero-input), heavy UI, economy can be gamed, web/mobile only.
- **Lessons:**
  - **Do** borrow the clear "activity → XP → gear → class" loop.
  - **Do** make equipment meaningful but bounded.
  - **Don't** require manual logging; CommitQuest's edge is automatic ingestion.
- **Link:** https://habitica.com/

### 2.9 Codewars / LeetCode (Reference, progression)

- **What:** Coding challenge platforms with ranks, katas, streaks, badges.
- **Strengths:** Clear rank progression, daily challenges, badges, community solutions.
- **Weaknesses:** Synthetic work (not real projects); grind-oriented; leaderboard pressure.
- **Lessons:**
  - **Do** use ranks/badges and daily challenges as a template for quests.
  - **Don't** reward synthetic busywork; reward real repos.
- **Links:** https://www.codewars.com/ · https://leetcode.com/

### 2.10 Strava / Fitbit (Reference, activity + social)

- **What:** Fitness tracking with segments, badges, challenges, kudos, clubs.
- **Strengths:** Social proof, personal records, seasonal challenges, tasteful celebration.
- **Weaknesses:** Comparison anxiety; privacy; gamification can distort behavior.
- **Lessons:**
  - **Do** use personal records ("longest streak", "most reviews in a week") and seasonal challenges.
  - **Don't** make social comparison mandatory; keep v1 single-player/local.
- **Links:** https://www.strava.com/ · https://www.fitbit.com/

### 2.11 MMOs / MUDs / roguelikes (Reference, fantasy UX)

- **What:** Persistent character progression, loot rarity, boss encounters, class identity.
- **Strengths:** Emotional attachment to characters, clear power fantasy, collectible loot, memorable encounters.
- **Weaknesses:** Grind, opaque formulas, power creep, time sinks.
- **Lessons:**
  - **Do** make the character sheet the emotional anchor; rare loot should feel special.
  - **Do** name monsters/themes after real developer pain (null pointers, merge conflicts).
  - **Don't** require grinding or punish absence.
- **References:** https://en.wikipedia.org/wiki/MUD · https://en.wikipedia.org/wiki/Roguelike

### 2.12 GitHub Wrapped / year-in-review tools (Direct-ish)

- **What:** Annual summaries of contributions (e.g., community "GitHub Wrapped" projects).
- **Strengths:** Shareable, delightful, reflective.
- **Weaknesses:** Once-a-year, static, not a persistent game.
- **Lessons:**
  - **Do** include a shareable weekly/monthly recap.
  - **Do** make reflection a core loop (the game *notices* your work).
- **Note:** These are community projects with varying reliability; treat as UX inspiration only.

---

## 3. Competitive matrix

| Product | Zero-input | GitHub-native | RPG progression | Terminal-native | Local/private | Explainable outcomes | Content-extensible |
|---|---|---|---|---|---|---|---|
| GitHub graph | ✅ | ✅ | ❌ | ❌ | ✅ | ✅ (counts) | ❌ |
| `gh` | ❌ | ✅ | ❌ | ✅ | ✅ | ✅ | ✅ (extensions) |
| gh-dash | ✅ (reads) | ✅ | ❌ | ✅ | ✅ | ✅ | ⚠️ config |
| lazygit | ❌ | ⚠️ | ❌ | ✅ | ✅ | ✅ | ⚠️ |
| WakaTime | ✅ | ⚠️ | ❌ | ❌ | ⚠️ cloud | ⚠️ | ❌ |
| Duolingo | ❌ | ❌ | ⚠️ | ❌ | ❌ | ⚠️ | ❌ |
| Habitica | ❌ | ❌ | ✅ | ❌ | ⚠️ | ⚠️ | ⚠️ |
| Codewars | ❌ | ❌ | ✅ | ❌ | ❌ | ✅ | ❌ |
| Strava | ✅ | ❌ | ⚠️ | ❌ | ❌ | ✅ | ❌ |
| **CommitQuest (target)** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ (deterministic) | ✅ JSON |

**Gap/positioning:** No mainstream product combines **zero-input GitHub activity + a persistent RPG + a polished terminal UI + explainable determinism + local privacy**. That intersection is the wedge.

---

## 4. What to borrow vs avoid (decision-ready)

| Borrow | Avoid |
|---|---|
| GitHub's trust + coverage transparency | Volume-only scoring |
| `gh`'s auth reuse + `--json` + exit codes | Requiring `gh` for core functionality |
| gh-dash/lazygit keyboard-first dashboards + footer hints | Full-screen-only UX that breaks pipes/CI |
| Charm's design-system discipline | Copying a generic pastel aesthetic |
| Duolingo's grace/freeze + celebration | Guilt-tripping notifications |
| Habitica's class/gear fantasy | Manual task logging |
| Codewars' badges/quests | Grind for grind's sake |
| Strava's personal records + seasonal challenges | Mandatory public comparison |
| MMO loot rarity + named bosses | Opaque formulas + power creep |
| GitHub Wrapped's reflection | Once-a-year-only value |

---

## 5. Threats and moats

**Threats**

- **`gh`/`gh-dash` extensions** could add a stats panel cheaply. *Mitigation:* deeper RPG systems + persistence + content community.
- **WakaTime/other trackers** could add gamification. *Mitigation:* GitHub-native and terminal-first; no IDE plugin required.
- **AI coding agents** change commit patterns (fewer, larger commits). *Mitigation:* weight PRs/reviews/issues; do not depend on commit volume; "season" model.
- **GitHub API changes** (e.g., 30-day retention in 2025). *Mitigation:* GraphQL backfill, local ledger, coverage transparency, caching.

**Moats (defensible, if executed)**

- A **consistent, explainable game economy** that is hard to bolt on.
- A **content ecosystem** (JSON monsters/items/quests) with community contributions.
- **Local-first trust** and a delightful terminal identity.
- **Deterministic replays** (`battle show/replay`) — a unique, verifiable mechanic.

---

## 6. References

- GitHub contribution graph: https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-github-profile/managing-contribution-settings-on-your-profile/viewing-contributions-on-your-profile
- GitHub CLI: https://cli.github.com/
- gh-dash: https://github.com/dlvhdr/gh-dash
- lazygit: https://github.com/jesseduffield/lazygit
- Charm / Bubble Tea / Lip Gloss: https://charm.sh/
- WakaTime: https://wakatime.com/
- Duolingo streak design: https://blog.duolingo.com/how-duolingo-streak-builds-habit/
- Habitica: https://habitica.com/
- Codewars: https://www.codewars.com/
- Strava: https://www.strava.com/
- MUD (history): https://en.wikipedia.org/wiki/MUD
- Roguelike (history): https://en.wikipedia.org/wiki/Roguelike
- GitHub events retention changelog: https://github.blog/changelog/2024-11-08-upcoming-changes-to-data-retention-for-events-api-atom-feed-timeline-and-dashboard-feed-features/
