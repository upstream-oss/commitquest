// @ts-check
/**
 * Duel screen: two GitHub users, one shared window, one seeded fight. Pure renderers plus a presenter that
 * plays the rounds (with sound) when the terminal is interactive.
 */
import { bar, padEnd, truncate } from '../ui/kit.js'

const BAR = 20

/** @typedef {import('../core-contract.js').DuelResult} DuelResult */

/**
 * @param {import('../ui/kit.js').UI} ui @param {DuelResult} d @param {string} me  the challenger's login
 * @returns {string[]}
 */
export function renderDuelHeader(ui, d, me) {
  const { theme: t, glyphs: g } = ui
  const [a, b] = d.fighters
  const name = (/** @type {typeof a} */ f) => (f.login === me ? t.success(f.login) : t.danger(f.login))
  const row = (/** @type {string} */ label, /** @type {(f: typeof a) => string|number} */ pick) =>
    `  ${t.muted(padEnd(label, 17))}${padEnd(String(pick(a)), 16)}${padEnd(String(pick(b)), 16)}`
  return [
    `${t.bold(t.brand(`${g.swords} DUEL`))}  ${name(a)} ${t.muted('vs')} ${name(b)}`,
    t.muted(`  Last ${d.window.days} days (${d.window.from} to ${d.window.to}, UTC) · public activity only`),
    '',
    `  ${padEnd('', 17)}${padEnd(truncate(a.login, 15), 16)}${padEnd(truncate(b.login, 15), 16)}`,
    row('Level', (f) => f.level),
    row('XP (window)', (f) => f.xp ?? 0),
    row('Activities', (f) => f.activities ?? 0),
    row('Active days', (f) => f.activeDays ?? 0),
    row('STR / CON / DEX', (f) => `${f.stats.str} / ${f.stats.con} / ${f.stats.dex}`),
    row('HP', (f) => f.maxHp),
    ...(d.complete
      ? []
      : ['', t.reward(`  ${g.bolt} One side has more events than GitHub exposes (300): their window is cut short.`)]),
    '',
  ]
}

/**
 * @param {import('../ui/kit.js').UI} ui @param {DuelResult} d @param {DuelResult['rounds'][number]} r @param {string} me
 */
export function renderRound(ui, d, r, me) {
  const { theme: t } = ui
  const maxHp = Object.fromEntries(d.fighters.map((f) => [f.login, f.maxHp]))
  const mine = r.attacker === me
  const paint = mine ? t.success : t.danger
  const left = r.hp[r.defender]
  const pct = (left / maxHp[r.defender]) * 100
  const hit = `${paint(padEnd(truncate(r.attacker, 14), 14))} hits ${padEnd(truncate(r.defender, 14), 14)}`
  const dmg = r.crit ? t.bold(t.reward(`-${r.damage}!`)) : t.text(`-${r.damage}`)
  return `  ${t.muted(padEnd(String(r.n), 3))}${hit} ${padEnd(dmg, 8)} [${bar(ui, pct, BAR, mine ? t.danger : t.success)}] ${left}/${maxHp[r.defender]}`
}

/** @param {import('../ui/kit.js').UI} ui @param {DuelResult} d @param {string} me */
export function renderDuelResult(ui, d, me) {
  const { theme: t, glyphs: g } = ui
  const how = d.endedBy === 'knockout' ? 'knockout' : `${d.rounds.length} rounds, most HP left`
  const line = !d.winner
    ? t.reward(`${g.swords} A draw.`)
    : d.winner === me
      ? t.success(`${g.ok} ${d.winner} wins by ${how}.`)
      : t.danger(`${g.swords} ${d.winner} wins by ${how}.`)
  return [
    '',
    `  ${t.bold(line)}`,
    t.muted(`  Seed ${d.seed}: the same two players and window always give this fight. Run it again to check.`),
  ]
}

/**
 * @param {import('../cli/context.js').Ctx} ctx @param {DuelResult} d @param {string} me
 */
export async function presentDuel(ctx, d, me) {
  if (ctx.caps.animation && !ctx.caps.json) {
    const { presentDuelArena } = await import('./duel-arena.js')
    return presentDuelArena(ctx, d, me, { speed: Number(ctx.env.CQ_BATTLE_SPEED) || 1 })
  }
  const ui = ctx.ui()
  for (const l of renderDuelHeader(ui, d, me)) ctx.out(l)
  const pace = ctx.caps.animation && !ctx.caps.json
  for (const r of d.rounds) {
    ctx.out(renderRound(ui, d, r, me))
    ctx.sound.play(r.attacker === me ? (r.crit ? 'crit' : 'hit') : 'hurt')
    if (pace && !ctx.signal.aborted) await ctx.clock.sleep(r.crit ? 520 : 380, ctx.signal)
  }
  for (const l of renderDuelResult(ui, d, me)) ctx.out(l)
  ctx.sound.play(!d.winner ? 'done' : d.winner === me ? 'victory' : 'defeat')
}
