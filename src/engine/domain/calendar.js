// @ts-check
/**
 * Calendar-date arithmetic on local dates written as `YYYY-MM-DD`. The caller
 * has already turned instants into local dates with an explicit time zone, so
 * nothing here reads a clock or the host time zone.
 */

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** @param {string} localDate @returns {number} days since 1970-01-01 */
export function dayNumber(localDate) {
  const m = DATE.exec(localDate)
  if (!m) throw new RangeError(`expected a local date like 2026-12-05, got ${localDate}`)
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (new Date(ms).toISOString().slice(0, 10) !== localDate) throw new RangeError(`not a calendar date: ${localDate}`)
  return ms / 86_400_000
}

/** @param {number} day @returns {string} */
export const fromDayNumber = (day) => new Date(day * 86_400_000).toISOString().slice(0, 10)

/** @param {string} localDate @param {number} days */
export const addDays = (localDate, days) => fromDayNumber(dayNumber(localDate) + days)

/**
 * The trailing window of `days` local dates that ends on (and includes) `today`.
 * @param {string} today @param {number} days
 */
export function trailingWindow(today, days) {
  return { start: addDays(today, -(days - 1)), end: fromDayNumber(dayNumber(today)) }
}
