// @ts-check
/**
 * Recognises the guards there are, from their instructions. What a guard may be
 * is written here a second time, apart from the engine, so that a mistake in
 * the engine cannot hide itself.
 */
import { Reader } from "./reader.js";
import { GUARD_ERRORS } from "./refusals.js";

/** @typedef {import("./rules.js").Rule} Rule */
/** @typedef {{ depth: number, code: string, note: string }} Line */
/** @typedef {{ module: string, name: string }} Import */
/**
 * @typedef {object} Body
 * @property {Line[]} listing
 * @property {string} locals
 * @property {number} next the function it hands over to, or `CLOSED`
 */

export const CLOSED = -1;

/** Marks what does not belong in a guard. */
const UNKNOWN = "not part of a guard";

/** The host calls guards make: a name for the shapes below, and what it does. @type {Record<string, [string, string]>} */
const HOST_CALLS = {
  "l.0": ["has", "storage has?"],
  "l.1": ["get", "storage get"],
  "l._": ["put", "storage put"],
  "x.4": ["seconds", "what time is it?"],
  "x.3": ["ledgers", "which ledger is this?"],
  "x.0": ["compare", "compare two values"],
  "v.3": ["length", "length of a list"],
  "v.1": ["item", "item of a list"],
  "m.1": ["field", "field of an item"],
  "b.j": ["symbol", "name, from the contract's memory"],
};

/** The few instructions guards are made of. @type {Record<number, string>} */
const PLAIN = {
  0x0f: "return",
  0x1a: "drop",
  0x51: "i64.eq",
  0x52: "i64.ne",
  0x53: "i64.lt_s",
  0x54: "i64.lt_u",
  0x55: "i64.gt_s",
  0x72: "i32.or",
  0x7c: "i64.add",
  0x7d: "i64.sub",
  0x7e: "i64.mul",
  0x80: "i64.div_u",
  0x83: "i64.and",
  0x84: "i64.or",
  0x86: "i64.shl",
  0x87: "i64.shr_s",
  0x88: "i64.shr_u",
};

/** Those followed by one number. @type {Record<number, string>} */
const NUMBERED = { 0x0c: "br", 0x20: "local.get", 0x21: "local.set", 0x22: "local.tee" };

/**
 * @param {Uint8Array} body @param {Import[]} imports
 * @param {(index: number) => string} callee says which function of the contract this is
 * @returns {Body}
 */
export function disassemble(body, imports, callee) {
  const r = new Reader(body);
  r.number(); // size
  let locals = "";
  for (let n = r.number(); n > 0; n--) locals += `${r.number()} ${typeName(r.byte())}`;
  /** @type {Line[]} */
  const lines = [];
  let next = CLOSED;
  let depth = 0;
  const add = (/** @type {string} */ code, note = "") => lines.push({ depth, code, note });
  while (r.at < body.length) {
    const op = r.byte();
    if (op === 0x0b) {
      depth -= 1;
      if (depth >= 0) add("end");
    } else if (op === 0x03 || op === 0x04) {
      const [name, result] = [op === 0x03 ? "loop" : "if", r.byte()];
      add(result === 0x40 ? name : `${name} (result ${typeName(result)})`);
      depth += 1;
    } else if (op === 0x05) {
      depth -= 1;
      add("else");
      depth += 1;
    } else if (op === 0x10) {
      const index = r.number();
      const from = imports[index];
      if (from) add(`call ${index}`, HOST_CALLS[`${from.module}.${from.name}`]?.[1] ?? UNKNOWN);
      else {
        next = index;
        add(`call ${index}`, callee(index));
      }
    } else if (op === 0x42) {
      const value = r.signed();
      add(`i64.const ${value}`, meaning(value));
    } else if (NUMBERED[op]) add(`${NUMBERED[op]} ${r.number()}`);
    else add(PLAIN[op] ?? `0x${op.toString(16)}`, PLAIN[op] ? "" : UNKNOWN);
  }
  return { listing: lines, locals, next };
}

/** @param {number} type */
const typeName = (type) => (type === 0x7e ? "i64" : `0x${type.toString(16)}`);

const SYMBOL = "_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Says what a constant stands for in Soroban, when it is an error or a name. @param {bigint} value */
function meaning(value) {
  const tag = value & 0xffn;
  const error = GUARD_ERRORS[Number(value >> 32n)];
  if (tag === 3n && error) return `error ${value >> 32n}, ${error.name}`;
  const [, prefix] = /^(_cl[qt])\d{5}$/.exec(symbol(value)) ?? [];
  if (!prefix) return "";
  return `the ${prefix === "_clq" ? "counter" : "time of the counter"} ${symbol(value)}`;
}

/** A name of up to nine letters, packed in a value. @param {bigint} value */
function symbol(value) {
  if ((value & 0xffn) !== 14n || value < 0n) return "";
  let name = "";
  for (let rest = value >> 8n; rest > 0n; rest >>= 6n) name = SYMBOL[Number(rest & 63n) - 1] + name;
  return name;
}

// The shape of each guard. Words in braces stand for numbers: the same word is
// the same number everywhere, and the reader below says which ones are allowed.

const READABLE_AMOUNT = `
  local.get {arg}
  i64.const 254
  i64.and
  i64.const 10
  i64.ne
  local.get {arg}
  i64.const 0
  i64.lt_s
  i32.or
  if
    i64.const {UnreadableAmount}
    return
  end`;
const UNDER_THE_CAP = `
  i64.const {cap}
  i64.gt_s
  if
    i64.const {CapReached}
    return
  end
  i64.const {counter}
  local.get {local0}
  i64.const 8
  i64.shl
  i64.const 11
  i64.or
  i64.const 2
  call {put}
  drop`;
/** @param {"counter" | "since"} entry */
const exists = (entry) => `
  i64.const {${entry}}
  i64.const 2
  call {has}
  i64.const 1
  i64.eq`;
const COUNTED = `
  i64.const {counter}
  i64.const 2
  call {get}
  i64.const 8
  i64.shr_s`;

/** @param {"seconds" | "ledgers"} clock @param {number} shift from a value to its number */
const refilling = (clock, shift) => `${READABLE_AMOUNT}
  call {${clock}}
  local.set {local1}
  ${exists("since")}
  if
    local.get {local1}
    i64.const ${shift}
    i64.shr_u
    i64.const {since}
    i64.const 2
    call {get}
    i64.const ${shift}
    i64.shr_u
    i64.sub
    local.tee {local2}
    i64.const {period}
    i64.lt_u
    if
      ${COUNTED}
      local.get {local2}
      i64.const {rate}
      i64.mul
      i64.sub
      local.get {local2}
      i64.const {rest}
      i64.mul
      i64.const {period}
      i64.div_u
      i64.sub
      local.tee {local0}
      i64.const 0
      i64.lt_s
      if
        i64.const 0
        local.set {local0}
      end
    end
  end
  local.get {local0}
  local.get {arg}
  i64.const 8
  i64.shr_s
  i64.add
  local.tee {local0}
  ${UNDER_THE_CAP}
  i64.const {since}
  local.get {local1}
  i64.const 2
  call {put}
  drop`;

/** What the numbers of a guard can be, once its shape is right. */
/** @typedef {(n: Record<string, bigint>, memory: Memory) => Rule | null} Meaning */
/** @typedef {(address: number, size: number) => string | null} Memory reads the contract's memory at the start of a call */

/** @type {Meaning} */
const capped = ({ cap, counter }) =>
  symbol(counter).startsWith("_clq") && cap >= 0n && cap < 1n << 55n
    ? { tag: "Cap", values: [cap] }
    : null;

/** @param {"Seconds" | "Ledgers"} tag @returns {Meaning} */
const cappedPer = (tag) => (n, memory) => {
  const { cap, counter, since, period, rate, rest } = n;
  const paired = symbol(since) === symbol(counter).replace("_clq", "_clt");
  const divided = period > 0n && period <= 31_622_400n && rate === cap / period;
  if (!capped(n, memory) || !paired || !divided || rest !== cap % period) return null;
  return { tag: "CapPer", values: [cap, { tag, values: [Number(period)] }] };
};

/** A `u32` inside a value, or null. @param {bigint} value */
const u32 = (value) =>
  (value & 0xffffffffn) === 4n ? Number(BigInt.asUintN(32, value >> 32n)) : null;

/** @type {{ shape: string, locals: string, meaning: Meaning }[]} */
const SHAPES = [
  {
    shape: `${READABLE_AMOUNT}
      local.get {arg}
      i64.const 8
      i64.shr_s
      ${exists("counter")}
      if (result i64)
        ${COUNTED}
      else
        i64.const 0
      end
      i64.add
      local.tee {local0}
      ${UNDER_THE_CAP}`,
    locals: "1 i64",
    meaning: capped,
  },
  { shape: refilling("seconds", 8), locals: "3 i64", meaning: cappedPer("Seconds") },
  { shape: refilling("ledgers", 32), locals: "3 i64", meaning: cappedPer("Ledgers") },
  {
    shape: `
      local.get {arg}
      local.get {other}
      i64.eq
      if
        i64.const {SameArgument}
        return
      end
      local.get {arg}
      local.get {other}
      i64.or
      i64.const 64
      i64.and
      i64.const 0
      i64.ne
      if
        local.get {arg}
        local.get {other}
        call {compare}
        i64.const 0
        i64.eq
        if
          i64.const {SameArgument}
          return
        end
      end`,
    locals: "",
    meaning: ({ arg, other, params }) =>
      other !== arg && other < params ? { tag: "Distinct", values: [Number(other)] } : null,
  },
  {
    shape: `
      i64.const {address}
      i64.const {size}
      call {symbol}
      local.set {local0}
      local.get {arg}
      call {length}
      local.set {local1}
      loop
        local.get {local1}
        i64.const 4
        i64.ne
        if
          local.get {arg}
          local.get {local1}
          i64.const 4294967296
          i64.sub
          local.tee {local1}
          call {item}
          local.get {local0}
          call {field}
          i64.const {value}
          i64.eq
          if
            i64.const {RefusedItem}
            return
          end
          br 1
        end
      end`,
    locals: "2 i64",
    meaning: ({ address, size, value }, memory) => {
      const [at, length, refused] = [address, size, value].map(u32);
      if (at === null || length === null || refused === null) return null;
      const field = memory(at, length);
      return field && /^\w{1,32}$/.test(field)
        ? { tag: "Without", values: [field, refused] }
        : null;
    },
  },
];

const lines = (/** @type {string} */ shape) =>
  shape
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * The rule a function applies, if it is one of the guards there are, and the
 * argument it looks at.
 * @param {Body} body @param {number} params @param {Import[]} imports @param {Memory} memory
 * @returns {{ rule: Rule, arg: number } | null}
 */
export function recognise({ listing, locals, next }, params, imports, memory) {
  /** What is known before reading: errors, host calls, and where the locals are. @type {Record<string, bigint>} */
  const known = { params: BigInt(params), next: BigInt(next) };
  for (const [number, { name }] of Object.entries(GUARD_ERRORS))
    known[name] = (BigInt(number) << 32n) | 3n;
  for (const [from, [call]] of Object.entries(HOST_CALLS))
    known[call] = BigInt(imports.findIndex(({ module, name }) => `${module}.${name}` === from));
  for (let i = 0; i < 3; i++) known[`local${i}`] = BigInt(params + i);

  if (next === CLOSED) {
    const closed = locals === "" && match(listing, ["i64.const {DoorClosed}"], known);
    return closed ? { rule: { tag: "Close" }, arg: 0 } : null;
  }
  // Every other guard ends by handing over the arguments as they came.
  const handOver = Array.from({ length: params }, (_, i) => `local.get ${i}`);
  for (const { shape, locals: expected, meaning } of SHAPES) {
    const found = match(listing, [...lines(shape), ...handOver, "call {next}"], known);
    if (!found) continue;
    const rule = locals === expected && found.arg < params && meaning(found, memory);
    return rule ? { rule, arg: Number(found.arg) } : null;
  }
  return null;
}

/**
 * The numbers that make a shape and a listing the same, if there are any.
 * @param {Line[]} listing @param {string[]} shape @param {Record<string, bigint>} known
 */
function match(listing, shape, known) {
  if (listing.length !== shape.length) return null;
  const found = { ...known };
  for (const [i, { code }] of listing.entries()) {
    const [, before, hole] = /^(.*)\{(\w+)\}$/.exec(shape[i]) ?? [];
    if (!hole) {
      if (code !== shape[i]) return null;
      continue;
    }
    const number = code.slice(before.length);
    if (!code.startsWith(before) || !/^-?\d+$/.test(number)) return null;
    found[hole] ??= BigInt(number);
    if (found[hole] !== BigInt(number)) return null;
  }
  return found;
}
