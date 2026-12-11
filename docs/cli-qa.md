# CLI manual QA checklist

Run before a release or any change to `src/ui/**`. The automated suite
(`npm test`) covers rendering at 120/80/60/40 columns, ASCII, `--json`, piped
output and scripted keypresses. This list covers what only a real terminal can
show: colors, glyph fonts, resize, raw mode and Ctrl+C.

Record each result as **pass**, **fail (note)** or **not run**. Never mark a row
pass without running it in that terminal.

## Script (about 5 minutes per terminal)

1. `commitquest demo --fast`: logo, sync spinners, sheet reveal, feed, battle
   arena, outro. Purple flash between scenes. No leftover garbage lines.
2. `commitquest config onboarded false`, then `commitquest`: onboarding. Press `s`
   on the logo to skip the intro, quit with `q` at the rules card, run again and
   confirm "picking up where you left off".
3. Dashboard: `j/k`, `1-9`, `?` help overlay, `b` battle, `q` back. Resize the
   window while on the dashboard: it redraws, with no duplicated frames.
4. `commitquest battle` and press a key mid-fight: it jumps to the final transcript.
5. `commitquest inventory`: `j j e` equips Refactor Blade; detail pane at ≥100
   columns, inline detail when narrower.
6. `commitquest watch`: two-beat rewards, boss line blinks, `s` skips.
7. Press Ctrl+C during `sync` and during `demo`: exit code 130, cursor visible,
   prompt usable (no raw mode), no alternate screen left behind.
8. `commitquest profile --ascii` and `NO_COLOR=1 commitquest profile`: no box or
   block glyphs / no color.
9. `commitquest profile | cat` and `commitquest sync --json | jq .ok`: plain text
   / valid JSON only.
10. Width 40 (`COLUMNS=40` or a narrow pane) and height ~20: compact and tight
    layouts, nothing wraps.

## Terminal matrix

| Terminal | OS | Color | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Windows Terminal | Windows 11 | truecolor | pass | | | | | | | | | | Author run 2026-12-06, reported working overall; screen recording linked in PR #2. Steps not itemized. |
| Windows PowerShell 5.1 console | Windows 11 | 16/256 | not run | | | | | | | | | | |
| cmd.exe | Windows 11 | 16 | not run | | | | | | | | | | |
| VS Code integrated terminal | Windows / macOS | truecolor | not run | | | | | | | | | | |
| macOS Terminal.app | macOS | 256 | not run | | | | | | | | | | |
| iTerm2 | macOS | truecolor | not run | | | | | | | | | | |
| GNOME Terminal / Konsole | Linux | truecolor | not run | | | | | | | | | | |
| tmux (inside any of the above) | any | 256 | not run | | | | | | | | | | `TERM=screen-256color` |
| SSH session | any | varies | not run | | | | | | | | | | |
| CI (`CI=true`, piped) | any | none | covered by `npm run test:cli` | | | | | | | | | | |

## Evidence (recorded)

| Date | Environment | What ran | Result |
|---|---|---|---|
| 2026-12-06 | Windows 11, Node 24, Git Bash (piped) | `npm test` (validate + unit + CLI) | 77 unit pass; 36 CLI: 35 pass, 1 skipped (SIGINT test is POSIX-only) |
| 2026-12-06 | Windows 11, Windows Terminal (manual) | the UX run by hand, screen-recorded (link in PR #2) | reported working; per-step results not itemized |
| 2026-12-06 | Windows 11, Node 24, in-process fake TTY (100×40) | sync, dashboard nav, help overlay, watch, battle, inventory, onboarding, demo timing (~43 s; `--fast` ~24 s) | pass |

The "fake TTY" is a `Writable` stream with `isTTY = true` and a `PassThrough`
for scripted keys. It checks frame content, control sequences, key handling and
terminal restore. It does **not** check how a real terminal emulator draws them:
colors, fonts, glyph widths, resizing and raw-mode Ctrl+C. Those are the matrix
rows above. So far only Windows Terminal has a manual run; the other rows,
macOS and Linux, are still not run.

## Known limitations

- Blinking is done by re-rendering, never SGR 5, so it works everywhere,
  including terminals that disable blink.
- Terminals without Unicode fonts (legacy cmd.exe raster fonts) should use
  `--ascii` (or `config ascii true`). It's auto-detected only for `TERM=dumb`,
  a `C`/`POSIX` locale, or `CQ_ASCII=1`; the legacy Windows console isn't
  detected, so set it manually there.
- Below ~16 rows, the dashboard shows the tight layout (status line + menu).
- The battle arena redraws ~30 fps; at truecolor that is ~1.4 MB of output per
  fight. Over slow SSH links use `--no-animation` (or `config animation false`).
