// @ts-check
/**
 * Main dashboard (spec §3.5). Pure renderer + interactive loop.
 *   ≥100 cols: two-column grid · 60–99: stacked panels · <60: compact, no borders.
 * Panels are dropped lowest-priority-first so a frame never exceeds the
 * terminal height (in-place redraw breaks if it scrolls).
 */
import { bar, box, keyHints, labeledBar, padEnd, truncate, visibleWidth } from '../ui/kit.js'
import { columns, panel, stack } from '../ui/layout.js'
import { renderMenu } from '../ui/menu.js'
import { APP_VERSION } from '../shared/version.js'
import { activityLayout, eventRow } from './activity-format.js'
import { xpPercent } from './sheet.js'

export const MENU = Object.freeze([
  { id: 'character', label: 'Character', hint: 'stats & gear' },
  { id: 'activity', label: 'Activity', hint: 'live feed' },
  { id: 'battle', label: 'Battle', hint: 'fight a boss' },
  { id: 'inventory', label: 'Inventory', hint: 'equip items' },
  { id: 'quests', label: 'Quests', hint: 'goals & rewards' },
  { id: 'achievements', label: 'Achievements', hint: 'trophies' },
  { id: 'sync', label: 'Sync', hint: 'pull GitHub activity' },
  { id: 'settings', label: 'Settings', hint: 'animation, ascii, color' },
  { id: 'quit', label: 'Quit', hint: '' },
])

/**
 * @typedef {{
 *   character: import('../core-contract.js').Character,
 *   activity: import('../core-contract.js').ActivityEvent[],
 *   bosses: import('../core-contract.js').Boss[],
 *   quests: import('../core-contract.js').Quest[],
 * }} DashData
 */

/** @param {import('../cli/context.js').Ctx} ctx @returns {Promise<DashData>} */
export async function loadDashboard(ctx) {
  const [character, activity, bosses, quests] = await Promise.all([
    ctx.core.character.get(),
    ctx.core.activity.recent({ limit: 5 }),
    ctx.core.battles.pending(),
    ctx.core.quests.list({ status: 'active' }),
  ])
  return { character, activity, bosses, quests }
}

/** @param {import('../ui/kit.js').UI} ui @param {DashData} d @param {number} w inner */
function characterRows(ui, d, w) {
  const { theme: t, glyphs: g } = ui
  const c = d.character
  const buff = c.buffs[0]
  const barW = Math.max(6, Math.min(24, w - 18))
  return [
    ` ${t.bold(t.success(c.name))}  ${t.reward(c.class)}`,
    ` ${t.brand(`Lv ${c.level}`)}  ${labeledBar(ui, { label: 'XP', pct: xpPercent(c.xp, c.xpToNext), width: barW, labelPaint: t.muted })}`,
    ` ${t.muted(`${c.xp} / ${c.xpToNext} XP`)}`,
    ` ${t.reward(`${g.bolt} ${c.streakDays}-day streak`)}${buff ? `  ${t.success(`${g.sparkle} ${buff.name} +${buff.xpBonusPct}% XP`)}` : ''}`,
  ]
}

/** @param {import('../ui/kit.js').UI} ui @param {DashData} d @param {number} w */
function bossRows(ui, d, w) {
  const { theme: t, glyphs: g } = ui
  const b = d.bosses[0]
  if (!b) return [` ${t.muted('No boss lurking. Merge a PR to summon one.')}`]
  const barW = Math.max(6, Math.min(20, w - 16))
  return [
    ` ${t.bold(t.danger(`${g.swords} ${b.name}`))}${d.bosses.length > 1 ? t.muted(` +${d.bosses.length - 1} more`) : ''}`,
    ` ${t.muted('HP')} [${bar(ui, (b.hp / b.maxHp) * 100, barW, t.danger)}] ${t.text(`${b.hp}/${b.maxHp}`)}`,
    ` ${t.muted(`summoned by ${b.triggerRef} ${g.bullet}`)} ${t.bold(t.reward('Press B to fight'))}`,
  ]
}

/** @param {import('../ui/kit.js').UI} ui @param {DashData} d @param {number} w */
function activityRows(ui, d, w) {
  if (!d.activity.length) return [` ${ui.theme.muted('No activity yet. Push a commit, then run Sync.')}`]
  const buff = d.character.buffs[0]?.xpBonusPct ?? 50
  const layout = activityLayout(ui, d.activity, w - 1, buff)
  return d.activity.map(
    (e) => ` ${eventRow(ui, e, { streakDays: d.character.streakDays, buffPct: buff, width: w - 1, layout })}`,
  )
}

/** @param {import('../ui/kit.js').UI} ui @param {DashData} d @param {number} w */
function questRows(ui, d, w) {
  const t = ui.theme
  if (!d.quests.length) return [` ${t.muted('No active quests. Open an issue or pick one up on GitHub.')}`]
  const barW = 10
  return d.quests.map((q) => {
    const tail = ` [${bar(ui, (q.progress / q.target) * 100, barW, t.reward)}] ${q.progress}/${q.target}`
    const titleW = Math.max(6, w - 1 - visibleWidth(tail) - 1)
    return ` ${t.text(padEnd(truncate(q.title, titleW, ui.glyphs.ellipsis), titleW))}${tail}`
  })
}

/** Header line: brand left, version right. @param {import('../ui/kit.js').UI} ui @param {number} w */
function header(ui, w) {
  const t = ui.theme
  const left = `${t.bold(t.brand('COMMIT') + t.success('QUEST'))}  ${t.muted(ui.glyphs.bullet)} ${t.reward('Your GitHub Journey, Your RPG Adventure!')}`
  const right = t.muted(`v${APP_VERSION}`)
  if (visibleWidth(left) + visibleWidth(right) + 2 > w) return t.bold(t.brand('COMMIT') + t.success('QUEST'))
  return padEnd(left, w - visibleWidth(right)) + right
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {DashData} d
 * @param {{ selected?: number, interactive?: boolean, help?: boolean, toast?: string }} [o]
 * @returns {string[]}
 */
export function renderDashboard(ui, d, o = {}) {
  const lines = renderFull(ui, d, o)
  const maxH = o.interactive === false ? Infinity : Math.max(8, ui.rows - 1)
  return lines.length <= maxH || o.help ? lines : renderTight(ui, d, o)
}

/**
 * Short terminals: one status line, boss line, menu, footer.
 * @param {import('../ui/kit.js').UI} ui @param {DashData} d
 * @param {{ selected?: number, toast?: string }} o
 */
function renderTight(ui, d, { selected = 0, toast }) {
  const { theme: t, glyphs: g } = ui
  const c = d.character
  const pct = Math.floor(xpPercent(c.xp, c.xpToNext))
  const status = `${t.bold(t.brand('COMMIT') + t.success('QUEST'))} ${t.success(c.name)} ${t.muted(g.bullet)} ${t.brand(`Lv ${c.level}`)} ${t.muted(g.bullet)} ${t.text(`XP ${pct}%`)} ${t.muted(g.bullet)} ${t.reward(`${g.bolt}${c.streakDays}`)}`
  const b = d.bosses[0]
  const items = MENU.map((m) => (m.id === 'battle' && d.bosses.length ? { ...m, badge: g.bolt } : m))
  return [
    truncate(status, ui.cols, g.ellipsis),
    ...(b
      ? [
          truncate(
            `${t.danger(`${g.swords} ${b.name}`)} ${t.muted(`${b.hp}/${b.maxHp} HP ${g.bullet}`)} ${t.reward('Press B')}`,
            ui.cols,
            g.ellipsis,
          ),
        ]
      : []),
    '',
    ...renderMenu(ui, items, selected, { width: ui.cols }),
    ...(toast ? [toast] : []),
    keyHints(ui, d.bosses.length ? ['b fight'] : []),
  ]
}

/** @param {import('../ui/kit.js').UI} ui @param {DashData} d @param {{ selected?: number, interactive?: boolean, help?: boolean, toast?: string }} [o] */
function renderFull(ui, d, { selected = 0, interactive = true, help = false, toast } = {}) {
  const cols = ui.cols
  const items = MENU.map((m) => (m.id === 'battle' && d.bosses.length ? { ...m, badge: ui.glyphs.bolt } : m))
  const footer = interactive
    ? [keyHints(ui, d.bosses.length ? ['b fight'] : [])]
    : [ui.theme.muted('Run `commitquest help` to see every command.')]
  const toastLines = toast ? [toast] : []
  const maxH = interactive ? Math.max(8, ui.rows - 1) : Infinity

  if (help) return [header(ui, Math.min(cols, 100)), '', ...renderHelp(ui, Math.min(cols, 64)), '', ...footer]

  // Compact (<60): borderless list.
  if (cols < 60) {
    const w = cols
    const blocks = [
      panel(ui, 'Character', characterRows(ui, d, w), { width: w, bare: true }),
      panel(ui, 'Boss', bossRows(ui, d, w), { width: w, bare: true, accent: ui.theme.danger }),
      ...(interactive
        ? [panel(ui, 'Menu', renderMenu(ui, items, selected, { width: w }), { width: w, bare: true })]
        : []),
      panel(ui, 'Quests', questRows(ui, d, w), { width: w, bare: true, accent: ui.theme.reward }),
      panel(ui, 'Recent activity', activityRows(ui, d, w), { width: w, bare: true, accent: ui.theme.success }),
    ]
    return fitHeight(
      [ui.theme.bold(ui.theme.brand('COMMIT') + ui.theme.success('QUEST')), ''],
      blocks,
      [...toastLines, ...footer],
      maxH,
      interactive ? 3 : Infinity,
    )
  }

  // Stacked (60–99).
  if (cols < 100) {
    const w = Math.min(cols, 90)
    const blocks = [
      panel(ui, 'Character', characterRows(ui, d, w - 2), { width: w }),
      ...(interactive ? [panel(ui, 'Menu', renderMenu(ui, items, selected, { width: w - 2 }), { width: w })] : []),
      panel(ui, 'Boss', bossRows(ui, d, w - 2), { width: w, accent: ui.theme.danger }),
      panel(ui, 'Active quests', questRows(ui, d, w - 2), { width: w, accent: ui.theme.reward }),
      panel(ui, 'Recent activity', activityRows(ui, d, w - 2), { width: w, accent: ui.theme.success }),
    ]
    return fitHeight([header(ui, w), ''], blocks, [...toastLines, ...footer], maxH, interactive ? 2 : Infinity)
  }

  // Grid (≥100).
  const total = Math.min(cols, 140)
  const lw = cols < 110 ? 40 : 46
  const rw = total - 2 - lw
  const left = stack([
    panel(ui, 'Character', characterRows(ui, d, lw - 2), { width: lw }),
    ...(interactive ? [panel(ui, 'Menu', renderMenu(ui, items, selected, { width: lw - 2 }), { width: lw })] : []),
  ])
  const rightBlocks = [
    panel(ui, 'Boss', bossRows(ui, d, rw - 2), { width: rw, accent: ui.theme.danger }),
    panel(ui, 'Recent activity', activityRows(ui, d, rw - 2), { width: rw, accent: ui.theme.success }),
    panel(ui, 'Active quests', questRows(ui, d, rw - 2), { width: rw, accent: ui.theme.reward }),
  ]
  const budget = maxH - 2 - toastLines.length - footer.length - 1
  let right = stack(rightBlocks)
  for (let n = rightBlocks.length - 1; n > 0 && right.length > budget; n -= 1) right = stack(rightBlocks.slice(0, n))
  return [header(ui, total), '', ...columns(left, right, lw), '', ...toastLines, ...footer]
}

/**
 * Keep header + blocks + footer within maxH, dropping trailing blocks first
 * (never below `keep` blocks).
 * @param {string[]} head @param {string[][]} blocks @param {string[]} foot @param {number} maxH @param {number} keep
 */
function fitHeight(head, blocks, foot, maxH, keep) {
  let n = blocks.length
  const build = (k) => [...head, ...stack(blocks.slice(0, k)), '', ...foot]
  let out = build(n)
  while (out.length > maxH && n > Math.min(keep, blocks.length)) {
    n -= 1
    out = build(n)
  }
  return out
}

/** Help overlay (spec §6). @param {import('../ui/kit.js').UI} ui @param {number} width */
export function renderHelp(ui, width) {
  const { theme: t, glyphs: g } = ui
  const rows = [
    [`${g.up}/${g.down}  j/k`, 'move'],
    [`${g.left}/${g.right}  h/l`, 'switch tabs'],
    ['Enter', 'select'],
    ['1-9', 'jump to a menu item'],
    ['Tab', 'next panel'],
    ['b', 'fight the pending boss'],
    ['e', 'equip / unequip'],
    ['s', 'skip animation'],
    ['?', 'toggle this help'],
    ['q  Esc', 'back (quit at the top level)'],
    ['Ctrl+C', 'exit immediately'],
  ]
  const inner = Math.max(30, width - 2)
  return box(
    ui,
    [
      { text: t.bold(t.brand('Keyboard')), align: 'center' },
      { divider: true },
      ...rows.map(([k, v]) => ` ${t.info(padEnd(k, 14))}${t.text(v)}`),
      '',
      ` ${t.muted('Press any key to close')}`,
    ],
    { inner, style: 'double', border: t.brand },
  )
}

/**
 * Interactive loop. Returns when the user quits.
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {DashData} data
 * @param {{ open: (id: string) => Promise<void>, reload: () => Promise<DashData> }} nav
 */
export async function runDashboard(ctx, data, nav) {
  const { term } = ctx
  let d = data
  let sel = 0
  let help = false
  /** @type {string | undefined} */
  let toast
  const draw = () => term.frame(renderDashboard(ctx.ui(), d, { selected: sel, help, toast }))
  term.enterAlt()
  term.hideCursor()
  const offResize = term.onResize(() => {
    term.clear()
    draw()
  })
  try {
    for (;;) {
      draw()
      const a = await ctx.keys.next(ctx.signal)
      if (ctx.signal.aborted) return
      toast = undefined
      if (help) {
        help = false
        continue
      }
      if (a.type === 'help') {
        help = true
        continue
      }
      if (a.type === 'back') return
      if (a.type === 'up') sel = (sel - 1 + MENU.length) % MENU.length
      else if (a.type === 'down' || a.type === 'tab') sel = (sel + 1) % MENU.length
      let id = null
      if (a.type === 'select') {
        if (a.n !== undefined) sel = Math.min(MENU.length, a.n) - 1
        id = MENU[sel].id
      } else if (a.type === 'fight') {
        if (d.bosses.length) id = 'battle'
        else toast = ctx.ui().theme.muted(`${ctx.ui().glyphs.dot} No boss to fight right now.`)
      }
      if (!id) continue
      if (id === 'quit') return
      term.clear()
      term.showCursor()
      try {
        await nav.open(id)
      } catch (e) {
        if (ctx.signal.aborted) return
        const { renderError } = await import('../ui/errors.js')
        term.clear()
        for (const l of renderError(ctx.ui(), e, { debug: ctx.caps.debug, redact: ctx.redact })) ctx.out(l)
        ctx.out(ctx.ui().theme.muted('  Press any key to return to the dashboard'))
        await ctx.keys.next(ctx.signal)
      }
      if (ctx.signal.aborted) return
      term.hideCursor()
      term.clear()
      try {
        d = await nav.reload()
      } catch {
        /* keep last good data */
      }
    }
  } finally {
    offResize()
    term.showCursor()
    term.leaveAlt()
  }
}
