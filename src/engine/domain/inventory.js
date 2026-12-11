// @ts-check
/**
 * Inventory and equipment rules (PRD sections 8.7 and 9.7, ADR-0001 D7). Pure:
 * functions take the current inventory and the item catalog and return the
 * journal entries to append, or throw an InventoryError.
 *
 * - Slots: weapon, offhand, head, body, trinket. An item without a `slot` in
 *   content is `none` and cannot be equipped.
 * - One item per slot. Equipping into an occupied slot replaces it in a single
 *   `item_equip` entry, so the swap is atomic.
 * - A unique item is never granted twice: a second drop is skipped.
 * - The first 50 items are the inventory; the rest are the stash. Nothing is
 *   ever dropped for lack of room.
 */

export const SLOTS = /** @type {const} */ (['weapon', 'offhand', 'head', 'body', 'trinket'])
export const INVENTORY_SOFT_CAP = 50
const STATS = /** @type {const} */ (['str', 'int', 'dex', 'con'])

/**
 * @typedef {typeof SLOTS[number]} Slot
 * @typedef {{ id: string, name: string, rarity?: string, slot?: Slot, unique?: boolean,
 *   stat_bonus?: Partial<Record<'str'|'int'|'dex'|'con', number>> }} Item
 * @typedef {{ itemId: string, quantity: number, acquiredAt?: string, source?: string | null }} OwnedItem
 * @typedef {{ items: OwnedItem[], equipped: Partial<Record<Slot, string | null>> }} Inventory
 */

/** Why an inventory change was refused. The engine maps it to a CommitQuestError (`CQ_STATE_CONFLICT`). */
export class InventoryError extends Error {
  /**
   * @param {'unknown-item'|'not-owned'|'not-equippable'|'wrong-slot'|'unknown-slot'} reason
   * @param {string} message @param {Record<string, unknown>} details
   */
  constructor(reason, message, details) {
    super(message)
    this.name = 'InventoryError'
    this.reason = reason
    this.details = details
  }
}

/**
 * Find an item by id, or by display name for content that still refers to items by name.
 * @param {readonly Item[]} catalog @param {string} ref
 */
export function findItem(catalog, ref) {
  return catalog.find((i) => i.id === ref) ?? catalog.find((i) => i.name === ref)
}

/** @param {Item} item @returns {Slot | 'none'} */
export const itemSlot = (item) => (item.slot && SLOTS.includes(item.slot) ? item.slot : 'none')

/** @param {Inventory} inventory @param {string} itemId */
const owns = (inventory, itemId) => inventory.items.some((i) => i.itemId === itemId)

/**
 * Plan a grant. Returns no entries when the item is unique and already owned.
 * @param {{ inventory: Inventory, catalog: readonly Item[], itemRef: string, id: string, source: string }} input
 *   `id` is the grant's stable journal id, for example `item:battle:<PR node id>`.
 */
export function planGrant({ inventory, catalog, itemRef, id, source }) {
  const item = findItem(catalog, itemRef)
  if (!item) throw new InventoryError('unknown-item', `Unknown item ${itemRef}.`, { itemRef })
  if (item.unique && owns(inventory, item.id)) return { entries: [], skipped: 'unique-owned', itemId: item.id }
  return {
    entries: [{ type: 'item_grant', id, payload: { itemId: item.id, quantity: 1, source } }],
    skipped: null,
    itemId: item.id,
  }
}

/**
 * Plan equipping an owned item into its slot.
 * @param {{ inventory: Inventory, catalog: readonly Item[], itemId: string, slot?: string }} input
 */
export function planEquip({ inventory, catalog, itemId, slot }) {
  const item = findItem(catalog, itemId)
  if (!item) throw new InventoryError('unknown-item', `Unknown item ${itemId}.`, { itemId })
  if (!owns(inventory, item.id))
    throw new InventoryError('not-owned', `${item.name} is not in your inventory.`, { itemId })
  const own = itemSlot(item)
  if (own === 'none') {
    throw new InventoryError('not-equippable', `${item.name} has no equipment slot yet.`, { itemId })
  }
  if (slot !== undefined && slot !== own) {
    throw new InventoryError('wrong-slot', `${item.name} goes in the ${own} slot, not ${slot}.`, {
      itemId,
      slot,
      expected: own,
    })
  }
  const replaced = inventory.equipped[own] ?? null
  return {
    entries: replaced === item.id ? [] : [{ type: 'item_equip', payload: { slot: own, itemId: item.id } }],
    slot: own,
    replaced: replaced === item.id ? null : replaced,
  }
}

/**
 * Plan emptying a slot. An empty slot needs no entry.
 * @param {{ inventory: Inventory, slot: string }} input
 */
export function planUnequip({ inventory, slot }) {
  if (!SLOTS.includes(/** @type {Slot} */ (slot))) {
    throw new InventoryError('unknown-slot', `Unknown slot ${slot}.`, { slot, slots: [...SLOTS] })
  }
  const current = inventory.equipped[/** @type {Slot} */ (slot)] ?? null
  return { entries: current ? [{ type: 'item_unequip', payload: { slot } }] : [], removed: current }
}

/**
 * Split owned items into the inventory (first 50, in the order they were acquired) and the stash.
 * @param {Inventory} inventory
 */
export function inventoryView(inventory) {
  return {
    items: inventory.items.slice(0, INVENTORY_SOFT_CAP),
    stash: inventory.items.slice(INVENTORY_SOFT_CAP),
    equipped: Object.fromEntries(SLOTS.map((s) => [s, inventory.equipped[s] ?? null])),
  }
}

/**
 * Stat bonuses from equipped items, with each source listed so stats can be explained.
 * @param {Inventory} inventory @param {readonly Item[]} catalog
 */
export function equipmentBonuses(inventory, catalog) {
  const total = { str: 0, int: 0, dex: 0, con: 0 }
  const sources = []
  for (const slot of SLOTS) {
    const itemId = inventory.equipped[slot]
    if (!itemId) continue
    const item = findItem(catalog, itemId)
    if (!item) continue
    for (const stat of STATS) {
      const bonus = item.stat_bonus?.[stat] ?? 0
      if (bonus) {
        total[stat] += bonus
        sources.push({ slot, itemId: item.id, stat, bonus })
      }
    }
  }
  return { total, sources }
}
