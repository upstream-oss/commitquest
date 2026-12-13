// @ts-check
/**
 * Inventory (spec §3.7): Equipped (by slot) and Bag; arrows move, Enter/e
 * equip or unequip; detail pane at ≥100 cols, inline detail when narrow.
 */
import { box, divider, padEnd, rarityBadge, rarityName, screenHints, truncate } from '../ui/kit.js'
import { columns } from '../ui/layout.js'
import { windowRange } from '../ui/screen.js'
import { wrap } from '../ui/width.js'

export const SLOTS = Object.freeze(['weapon', 'offhand', 'head', 'body', 'trinket'])
export const DETAIL_MIN_COLS = 100

/** @typedef {import('../core-contract.js').Item} Item */
/** @typedef {{ item: Item, where: 'equipped' | 'bag' }} Entry */

/** Selectable entries in display order. @param {{ equipped: Item[], bag: Item[] }} inv @returns {Entry[]} */
export function entries(inv) {
  const eq = [...inv.equipped].sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot))
  return [
    ...eq.map((item) => ({ item, where: /** @type {const} */ ('equipped') })),
    ...inv.bag.map((item) => ({ item, where: /** @type {const} */ ('bag') })),
  ]
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * @param {import('../ui/kit.js').UI} ui
 * @param {{ equipped: Item[], bag: Item[] }} inv
 * @param {{ sel?: number, interactive?: boolean, toast?: string }} [o]
 * @returns {string[]}
 */
export function renderInventory(ui, inv, { sel = 0, interactive = true, toast } = {}) {
  const { theme: t, glyphs: g } = ui
  const list = entries(inv)
  const wide = ui.cols >= DETAIL_MIN_COLS
  const lw = wide ? 54 : Math.min(ui.cols, 80)
  const selected = interactive ? list[sel] : undefined
  const nameW = Math.max(10, lw - 14 - 12)

  /** @param {Entry} e @param {number} i @param {string} [prefix] */
  const row = (e, i, prefix = '') => {
    const on = interactive && i === sel
    const ptr = on ? t.brand(g.pointer) : ' '
    const name = rarityName(ui, truncate(e.item.name, nameW, g.ellipsis), e.item.rarity)
    const body = `${prefix}${on ? t.bold(name) : name} ${rarityBadge(ui, e.item.rarity)}`
    return truncate(`${ptr} ${body}`, lw, g.ellipsis)
  }
  /** @param {Item} it */
  const inline = (it) => wrap(it.description, Math.max(20, lw - 6)).map((l) => `     ${t.muted(l)}`)

  const left = [t.bold(t.brand('Inventory')), '']
  left.push(divider(ui, Math.min(lw, 40), 'Equipped'))
  let idx = 0
  for (const slot of SLOTS) {
    const items = list.filter((e) => e.where === 'equipped' && e.item.slot === slot)
    if (!items.length) {
      left.push(`  ${t.muted(padEnd(cap(slot), 9))}${t.muted('empty')}`)
      continue
    }
    for (const e of items) {
      left.push(row(e, idx, t.muted(padEnd(cap(slot), 9))))
      if (!wide && selected === e) left.push(...inline(e.item))
      idx += 1
    }
  }
  left.push('', divider(ui, Math.min(lw, 40), `Bag (${inv.bag.length})`))
  const bag = list.filter((e) => e.where === 'bag')
  if (!bag.length) left.push(`  ${t.muted('Your bag is empty. Merge PRs and close issues to earn items.')}`)
  const maxBag = interactive ? Math.max(3, ui.rows - left.length - 6) : Infinity
  const { start, end } = windowRange(bag.length, Math.max(0, sel - idx), maxBag)
  if (start > 0) left.push(`  ${t.muted(`${g.up} ${start} more`)}`)
  bag.slice(start, end).forEach((e, k) => {
    left.push(row(e, idx + start + k))
    if (!wide && selected === e) left.push(...inline(e.item))
  })
  if (end < bag.length) left.push(`  ${t.muted(`${g.down} ${bag.length - end} more`)}`)

  let out = left
  if (wide && selected) {
    const it = selected.item
    const dw = Math.min(44, ui.cols - lw - 2)
    const detail = box(
      ui,
      [
        ` ${t.bold(rarityName(ui, it.name, it.rarity))}`,
        ` ${rarityBadge(ui, it.rarity)} ${t.muted(`${g.bullet} ${cap(it.slot)}`)}`,
        { divider: true },
        ...wrap(it.description, dw - 4).map((l) => ` ${t.text(l)}`),
        '',
        ` ${t.muted(selected.where === 'equipped' ? 'Enter/e to unequip' : 'Enter/e to equip')}`,
      ],
      { inner: dw - 2, style: 'single', border: t.muted },
    )
    out = columns(left, ['', '', ...detail], lw)
  }
  if (toast) out.push('', toast)
  if (interactive) out.push('', screenHints(ui, [`${g.up}/${g.down} move`, 'Enter/e equip', 'q back']))
  return out
}

/** @param {import('../cli/context.js').Ctx} ctx */
export async function presentInventory(ctx) {
  const { screenLoop } = await import('../ui/screen.js')
  let inv = await ctx.core.inventory.list()
  let sel = 0
  /** @type {string | undefined} */
  let toast
  await screenLoop(ctx, {
    render: ({ final }) => renderInventory(ctx.ui(), inv, { sel, interactive: !final && ctx.caps.interactive, toast }),
    onKey: async (a) => {
      const list = entries(inv)
      toast = undefined
      if (a.type === 'back') return 'exit'
      if (a.type === 'up' && list.length) sel = (sel - 1 + list.length) % list.length
      if (a.type === 'down' && list.length) sel = (sel + 1) % list.length
      if ((a.type === 'equip' || (a.type === 'select' && a.n === undefined)) && list[sel]) {
        const { item, where } = list[sel]
        const ui = ctx.ui()
        try {
          if (where === 'equipped') await ctx.core.inventory.unequip(item.id)
          else await ctx.core.inventory.equip(item.id)
          ctx.sound.play('equip')
          inv = await ctx.core.inventory.list()
          const next = entries(inv).findIndex((e) => e.item.id === item.id)
          sel = Math.max(0, next)
          toast = ui.theme.success(`${ui.glyphs.ok} ${where === 'equipped' ? 'Unequipped' : 'Equipped'} ${item.name}`)
        } catch (e) {
          const { describeError } = await import('../ui/errors.js')
          toast = ui.theme.danger(`${ui.glyphs.fail} ${describeError(e).what}`)
        }
      }
    },
  })
}
