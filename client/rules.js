// @ts-check
/** The closed list of rules a guardian can choose from, and how to say them. */

/** @typedef {{ tag: "Seconds", values: [number] } | { tag: "Ledgers", values: [number] }} Period */
/**
 * @typedef {{ tag: "Close" }
 *   | { tag: "Cap", values: [bigint] }
 *   | { tag: "CapPer", values: [bigint, Period] }
 *   | { tag: "Distinct", values: [number] }
 *   | { tag: "Without", values: [string, number] }} Rule
 */

/** Refuse every call. @type {Rule} */
export const CLOSE = { tag: "Close" };
/** Let this much through in total. @param {bigint} total @returns {Rule} */
export const cap = (total) => ({ tag: "Cap", values: [total] });
/** The same, with a count that goes down with time. @param {bigint} total @param {Period} period @returns {Rule} */
export const capPer = (total, period) => ({ tag: "CapPer", values: [total, period] });
/** Refuse when the argument equals the one at this position. @param {number} other @returns {Rule} */
export const distinct = (other) => ({ tag: "Distinct", values: [other] });
/** Refuse a list if any item has this number in this field. @param {string} field @param {number} value @returns {Rule} */
export const without = (field, value) => ({ tag: "Without", values: [field, value] });

/** @param {number} n @returns {Period} */
export const seconds = (n) => ({ tag: "Seconds", values: [n] });
/** @param {number} n @returns {Period} */
export const ledgers = (n) => ({ tag: "Ledgers", values: [n] });

/** Whether the rule adds up amounts. @param {Rule} rule */
export const counts = (rule) => rule.tag === "Cap" || rule.tag === "CapPer";

/**
 * What a cap still lets through, from what its guard wrote down: how much
 * went out, and when for the last time.
 * @param {Rule} rule @param {{ used: bigint, since: number } | undefined} count
 * @param {{ Seconds: number, Ledgers: number }} now
 */
export function left(rule, count, now) {
  const [total, period] = /** @type {{ values: [bigint, Period?] }} */ (rule).values;
  if (!count) return total;
  let { used } = count;
  if (period) {
    const elapsed = BigInt(Math.max(0, now[period.tag] - count.since));
    used -= (elapsed * total) / BigInt(period.values[0]);
  }
  return used > 0n ? total - used : total;
}

const UNITS = /** @type {const} */ ([
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
]);
/** @param {number | bigint} n */
const count = (n) => n.toLocaleString("en-US");
/** @param {number} n @param {string} unit */
const some = (n, unit) => (n === 1 ? unit : `${count(n)} ${unit}s`);

/** Such as "day", "12 hours" or "17,280 ledgers". @param {Period} period */
export function lengthOf({ tag, values: [n] }) {
  if (tag === "Ledgers") return some(n, "ledger");
  const [unit, size] = UNITS.find(([, size]) => n % size === 0) ?? UNITS[3];
  return some(n / size, unit);
}

/**
 * A period, from `1d`, `12h`, `30m`, `90s`, or `17280l` for ledgers.
 * @param {string} text @returns {Period}
 */
export function periodFrom(text) {
  const [, digits, letter] = /^(\d+)([dhmsl])$/.exec(text) ?? [];
  if (!digits) throw new Error(`${text} is not a period, such as 1d, 12h, 30m, 90s or 17280l.`);
  if (letter === "l") return ledgers(Number(digits));
  const [, size] = /** @type {[string, number]} */ (UNITS.find(([unit]) => unit[0] === letter));
  return seconds(Number(digits) * size);
}

/**
 * What a rule does to the functions it guards, to put after their names.
 * @param {Rule} rule @param {number} [arg] the argument it looks at
 */
export function inWords(rule, arg) {
  switch (rule.tag) {
    case "Close":
      return "closed";
    case "Cap":
      return `capped at ${count(rule.values[0])} in total`;
    case "CapPer":
      return `capped at ${count(rule.values[0])} per ${lengthOf(rule.values[1])}`;
    case "Distinct":
      return `refused when argument ${arg ?? "chosen"} and argument ${rule.values[0]} are the same`;
    case "Without":
      return `refused when an item has ${rule.values[0]} = ${rule.values[1]}`;
  }
}
