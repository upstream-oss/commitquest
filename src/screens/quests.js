// @ts-check
/**
 * Quests (spec §3.8): Active / Done tabs (←/→), progress bars, rewards.
 * Completed quests show gold "✔ QUEST COMPLETED" with a brief sparkle the
 * first time the Done tab is viewed.
 */
import { bar, rarityName, screenHints, truncate } from '../ui/kit.js'
import { windowRange } from '../ui/screen.js'
import { wrap } from '../ui/width.js'

export const QUEST_BAR_CELLS = 8
const EMPTY = {
  active: 'No active quests. Open an issue or pick one up on GitHub.',
  done: 'No completed quests yet. Finish an active quest to see it here.',
}

/** @param {import('../ui/kit.js').UI} ui @param {'active'|'done'} tab @param {{ active: number, done: number }} counts */
export function renderTabs(ui, tab, counts) {
  const t = ui.theme
  const one = (id, label) => {
    const text = ` ${label} (${counts[id]}) `
    return id === tab ? t.bold(t.inverse(t.brand(text))) : t.muted(text)
  }
  return `${one('active', 'Active')} ${one('done', 'Done')}`
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Quest} q
 * @param {{ selected?: boolean, sparkle?: number }} [o] sparkle: frame index or -1
 */
export function questBlock(ui, q, { selected = false, sparkle = -1 } = {}) {
  const { theme: t, glyphs: g } = ui
  const w = Math.min(ui.cols, 80)
  const ptr = selected ? t.brand(g.pointer) : ' '
  const reward = `${t.success(`+${q.rewardXp} XP`)}${q.rewardItem ? ` ${t.muted('+')} ${rarityName(ui, q.rewardItem.name, q.rewardItem.rarity)}` : ''}`
  const title = truncate(q.title, Math.max(10, w - 24), g.ellipsis)
  const lines = [`${ptr} ${selected ? t.bold(t.text(title)) : t.text(title)}  ${reward}`]
  for (const l of wrap(q.description, w - 4)) lines.push(`   ${t.muted(l)}`)
  if (q.status === 'done') {
    const sp = sparkle >= 0 ? ['  ', ` ${g.sparkle}`, `${g.sparkle} `, `${g.sparkle}${g.sparkle}`][sparkle % 4] : ''
    lines.push(`   ${t.bold(t.reward(`${g.ok} QUEST COMPLETED`))}${sp ? ` ${t.reward(sp)}` : ''}`)
  } else {
    lines.push(
      `   [${bar(ui, (q.progress / q.target) * 100, QUEST_BAR_CELLS, t.reward)}] ${t.text(`${q.progress}/${q.target}`)}`,
    )
  }
  return lines.map((l) => truncate(l, ui.cols, g.ellipsis))
}

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {import('../core-contract.js').Quest[]} quests
 * @param {{ tab?: 'active'|'done', sel?: number, interactive?: boolean, sparkle?: number }} [o]
 */
export function renderQuests(ui, quests, { tab = 'active', sel = 0, interactive = true, sparkle = -1 } = {}) {
  const t = ui.theme
  const counts = {
    active: quests.filter((q) => q.status === 'active').length,
    done: quests.filter((q) => q.status === 'done').length,
  }
  /** @param {'active'|'done'} which @param {boolean} withSel */
  const section = (which, withSel) => {
    const list = quests.filter((q) => q.status === which)
    if (!list.length) return [`  ${t.muted(EMPTY[which])}`]
    const per = 4
    const max = interactive ? Math.max(1, Math.floor((ui.rows - 8) / per)) : list.length
    const { start, end } = windowRange(list.length, sel, max)
    const out = []
    if (start > 0) out.push(`  ${t.muted(`${ui.glyphs.up} ${start} more`)}`)
    list.slice(start, end).forEach((q, k) => {
      out.push(
        ...questBlock(ui, q, { selected: withSel && start + k === sel, sparkle: which === 'done' ? sparkle : -1 }),
        '',
      )
    })
    if (end < list.length) out.push(`  ${t.muted(`${ui.glyphs.down} ${list.length - end} more`)}`)
    while (out.at(-1) === '') out.pop()
    return out
  }
  if (!interactive) {
    return [
      t.bold(t.brand('Quests')),
      '',
      t.bold(t.text(`Active (${counts.active})`)),
      ...section('active', false),
      '',
      t.bold(t.text(`Done (${counts.done})`)),
      ...section('done', false),
    ]
  }
  return [
    `${t.bold(t.brand('Quests'))}   ${renderTabs(ui, tab, counts)}`,
    '',
    ...section(tab, true),
    '',
    screenHints(ui, [`${ui.glyphs.left}/${ui.glyphs.right} tabs`, `${ui.glyphs.up}/${ui.glyphs.down} move`, 'q back']),
  ]
}

/**
 * @param {import('../cli/context.js').Ctx} ctx
 * @param {import('../core-contract.js').Quest[]} quests
 * @param {{ tab?: 'active'|'done' }} [o]
 */
export async function presentQuests(ctx, quests, { tab: initial = 'active' } = {}) {
  const { screenLoop } = await import('../ui/screen.js')
  /** @type {'active'|'done'} */
  let tab = initial
  let sel = 0
  let sparkle = -1
  let sparkled = false
  const count = () => quests.filter((q) => q.status === tab).length
  const playSparkle = async () => {
    if (sparkled || tab !== 'done' || !ctx.caps.animation || ctx.clock.instant) return
    sparkled = true
    for (let f = 0; f < 8 && !ctx.signal.aborted; f += 1) {
      sparkle = f
      ctx.term.frame(renderQuests(ctx.ui(), quests, { tab, sel, sparkle }))
      await ctx.clock.sleep(90, ctx.signal)
    }
    sparkle = -1
  }
  await screenLoop(ctx, {
    render: ({ final }) =>
      renderQuests(ctx.ui(), quests, { tab, sel, interactive: !final && ctx.caps.interactive, sparkle }),
    onEnter: playSparkle,
    onKey: async (a) => {
      if (a.type === 'back') return 'exit'
      if (a.type === 'left' || a.type === 'right' || a.type === 'tab') {
        tab = tab === 'active' ? 'done' : 'active'
        sel = 0
        await playSparkle()
      }
      const n = count()
      if (a.type === 'up' && n) sel = (sel - 1 + n) % n
      if (a.type === 'down' && n) sel = (sel + 1) % n
    },
  })
}
