// @ts-check
/**
 * Reads Wasm modules to show what a patch changed. This is a second reading,
 * written apart from the patch engine, so that a mistake in the engine cannot
 * hide itself.
 */
import { GUARD_ERRORS } from "./refusals.js";

/**
 * @typedef {object} WasmFunction
 * @property {number} index
 * @property {number} start of its body, size included
 * @property {number} end
 */
/**
 * @typedef {object} Anatomy
 * @property {{ id: number, start: number, end: number }[]} sections
 * @property {number[]} params how many each type of function takes
 * @property {{ module: string, name: string }[]} imports functions only
 * @property {number[]} types of the functions written in the module
 * @property {WasmFunction[]} functions
 * @property {Map<string, number>} exports functions only
 * @property {Uint8Array} otherExports everything else in the export section
 */

class Reader {
  /** @param {Uint8Array} bytes @param {number} [at] @param {number} [end] */
  constructor(bytes, at = 0, end = bytes.length) {
    this.bytes = bytes;
    this.at = at;
    this.end = end;
  }

  byte() {
    if (this.at >= this.end) throw new Error("This is not a complete Wasm module.");
    return this.bytes[this.at++];
  }

  /** An unsigned number, 7 bits per byte. */
  number() {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = this.byte();
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  }

  /** A signed 64-bit number, 7 bits per byte. */
  signed() {
    let value = 0n;
    for (let shift = 0n; ;) {
      const byte = this.byte();
      value |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if (byte < 0x80) return BigInt.asIntN(64, byte & 0x40 ? value - (1n << shift) : value);
    }
  }

  text() {
    const size = this.number();
    this.at += size;
    return new TextDecoder().decode(this.bytes.subarray(this.at - size, this.at));
  }

  /** Skips a size limit, as used by tables and memories. */
  limits() {
    if (this.byte() & 1) this.number();
    this.number();
  }
}

/** @param {Uint8Array} code @returns {Anatomy} */
export function anatomy(code) {
  if (code.length < 8 || String.fromCharCode(...code.subarray(0, 4)) !== "\0asm") {
    throw new Error("This is not a Wasm module.");
  }
  /** @type {Anatomy} */
  const found = {
    sections: [],
    params: [],
    imports: [],
    types: [],
    functions: [],
    exports: new Map(),
    otherExports: new Uint8Array(),
  };
  const all = new Reader(code, 8);
  while (all.at < code.length) {
    const start = all.at;
    const id = all.byte();
    const size = all.number();
    const r = new Reader(code, all.at, all.at + size);
    all.at += size;
    found.sections.push({ id, start, end: all.at });
    if (id === 1) readTypes(r, found);
    if (id === 2) readImports(r, found);
    if (id === 3) for (let n = r.number(); n > 0; n--) found.types.push(r.number());
    if (id === 7) readExports(r, found);
    if (id === 10) {
      const count = r.number();
      for (let i = 0; i < count; i++) {
        const start = r.at;
        const size = r.number();
        r.at += size;
        found.functions.push({ index: found.imports.length + i, start, end: r.at });
      }
      if (r.at !== r.end) throw new Error("The sizes in this module do not add up.");
    }
  }
  return found;
}

/** @param {Reader} r @param {Anatomy} found */
function readTypes(r, found) {
  for (let n = r.number(); n > 0; n--) {
    if (r.byte() !== 0x60) throw new Error("This module has types we do not know.");
    const params = r.number();
    found.params.push(params);
    r.at += params;
    const results = r.number();
    r.at += results;
  }
}

/** @param {Reader} r @param {Anatomy} found */
function readImports(r, found) {
  for (let n = r.number(); n > 0; n--) {
    const [module, name, kind] = [r.text(), r.text(), r.byte()];
    if (kind === 0) {
      r.number();
      found.imports.push({ module, name });
    } else if (kind === 1) {
      r.byte();
      r.limits();
    } else if (kind === 2) {
      r.limits();
    } else {
      r.at += 2;
    }
  }
}

/** @param {Reader} r @param {Anatomy} found */
function readExports(r, found) {
  /** @type {number[]} */
  const others = [];
  for (let n = r.number(); n > 0; n--) {
    const start = r.at;
    const [name, kind, index] = [r.text(), r.byte(), r.number()];
    if (kind === 0) found.exports.set(name, index);
    else others.push(...r.bytes.subarray(start, r.at));
  }
  found.otherExports = Uint8Array.from(others);
}

/** @param {Uint8Array} a @param {Uint8Array} b */
export function sameBytes(a, b) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * @typedef {object} Comparison
 * @property {number} untouched functions with the very same bytes, in the same place
 * @property {Guard[]} added
 * @property {string[]} surprises any change a patch should not make
 */
/**
 * @typedef {object} Guard
 * @property {number} index @property {string} door the export it stands in front of
 * @property {number} next the function it hands over to, or `CLOSED`
 * @property {Uint8Array} bytes @property {Line[]} listing
 */
/** @typedef {{ depth: number, code: string, note: string }} Line */

const CLOSED = -1;

const [FUNCTIONS, EXPORTS, CODE] = [3, 7, 10];

/** What changed between two versions of a contract. @param {Uint8Array} before @param {Uint8Array} after @returns {Comparison} */
export function compare(before, after) {
  const [a, b] = [anatomy(before), anatomy(after)];
  /** @type {string[]} */
  const surprises = [];

  const rest = (/** @type {Uint8Array} */ code, /** @type {Anatomy} */ parts) =>
    parts.sections
      .filter(({ id }) => ![FUNCTIONS, EXPORTS, CODE].includes(id))
      .map(({ start, end }) => code.subarray(start, end));
  const [restA, restB] = [rest(before, a), rest(after, b)];
  if (restA.length !== restB.length || !restA.every((s, i) => sameBytes(s, restB[i]))) {
    surprises.push("A part other than functions and exports changed.");
  }
  if (!sameBytes(a.otherExports, b.otherExports)) surprises.push("An export changed.");
  if (!a.types.every((type, i) => type === b.types[i])) surprises.push("A signature changed.");

  const body = (/** @type {Uint8Array} */ code, /** @type {WasmFunction} */ f) =>
    code.subarray(f.start, f.end);
  const untouched = a.functions.filter(
    (f, i) => b.functions[i] && sameBytes(body(before, f), body(after, b.functions[i])),
  ).length;
  if (untouched !== a.functions.length) surprises.push("An existing function changed.");

  // The new functions should be guards. Each export that moved leads to one,
  // which hands over to an older guard or to the original, or to nothing if it
  // is a closed door.
  const firstNew = b.imports.length + a.functions.length;
  const nameOf = new Map([...a.exports].map(([name, index]) => [index, name]));
  const callee = (/** @type {number} */ index) =>
    index < firstNew
      ? `the original ${nameOf.get(index) ?? "function"}`
      : "the guard before this one";
  const typeOf = (/** @type {number} */ index) => b.types[index - b.imports.length];
  const guards = b.functions.slice(a.functions.length).map(({ index, start, end }) => {
    const bytes = after.subarray(start, end);
    const { listing, locals, next } = disassemble(bytes, b.imports, callee);
    const params = b.params[typeOf(index)];
    if (!isGuard({ listing, locals, next }, params, b.imports) || next >= index) {
      surprises.push("An added function does what no guard does.");
    }
    return { index, door: "", bytes, listing, next };
  });
  const guardAt = (/** @type {number} */ index) => guards[index - firstNew];
  for (const name of new Set([...a.exports.keys(), ...b.exports.keys()])) {
    const original = a.exports.get(name);
    let index = b.exports.get(name) ?? -1;
    while (index !== original) {
      const guard = guardAt(index);
      if (!guard || original === undefined) {
        surprises.push("An export leads somewhere unexpected.");
        break;
      }
      guard.door = name;
      if (typeOf(index) !== typeOf(original)) surprises.push("A guard has another signature.");
      if (guard.next === CLOSED || guard.next >= index) break;
      index = guard.next;
    }
  }
  // A closed door cuts off the guards that were there before.
  for (const guard of guards.filter(({ door }) => !door)) {
    let { next } = guard;
    while (guardAt(next)) next = guardAt(next).next;
    const door = nameOf.get(next);
    if (door && guards.some((g) => g.door === door && g.next === CLOSED)) guard.door = door;
    else surprises.push("A function was added that is not a guard.");
  }
  return { untouched, added: guards, surprises };
}

/** Marks what does not belong in a guard. */
const UNKNOWN = "not part of a guard";
/** The host calls a guard makes. @type {Record<string, string>} */
const HOST_CALLS = { "l.0": "storage has?", "l.1": "storage get", "l._": "storage put" };
/** The few instructions guards are made of. @type {Record<number, string>} */
const PLAIN = {
  0x05: "else",
  0x0f: "return",
  0x1a: "drop",
  0x51: "i64.eq",
  0x52: "i64.ne",
  0x53: "i64.lt_s",
  0x55: "i64.gt_s",
  0x72: "i32.or",
  0x7c: "i64.add",
  0x83: "i64.and",
  0x84: "i64.or",
  0x86: "i64.shl",
  0x87: "i64.shr_s",
};

/**
 * @param {Uint8Array} body @param {{ module: string, name: string }[]} imports
 * @param {(index: number) => string} callee says which function of the contract this is
 * @returns {{ listing: Line[], locals: string, next: number }}
 */
function disassemble(body, imports, callee) {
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
    } else if (op === 0x04) {
      const result = r.byte();
      add(result === 0x40 ? "if" : `if (result ${typeName(result)})`);
      depth += 1;
    } else if (op === 0x05) {
      depth -= 1;
      add("else");
      depth += 1;
    } else if (op === 0x10) {
      const index = r.number();
      const from = imports[index];
      if (from) add(`call ${index}`, HOST_CALLS[`${from.module}.${from.name}`] ?? UNKNOWN);
      else {
        next = index;
        add(`call ${index}`, callee(index));
      }
    } else if (op === 0x20) add(`local.get ${r.number()}`);
    else if (op === 0x22) add(`local.tee ${r.number()}`);
    else if (op === 0x42) {
      const value = r.signed();
      add(`i64.const ${value}`, meaning(value));
    } else add(PLAIN[op] ?? `0x${op.toString(16)}`, PLAIN[op] ? "" : UNKNOWN);
  }
  return { listing: lines, locals, next };
}

/** @param {number} type */
const typeName = (type) => (type === 0x7e ? "i64" : `0x${type.toString(16)}`);
/** The Soroban value of an error. @param {number} code */
const error = (code) => (BigInt(code) << 32n) | 3n;

/**
 * Whether a function is one of the two guards there are. Only the amount it
 * looks at, the counter, the cap and the function it hands over to can vary.
 * @param {ReturnType<typeof disassemble>} body @param {number} params
 * @param {{ module: string, name: string }[]} imports
 */
function isGuard({ listing, locals, next }, params, imports) {
  const found = listing.map(({ code }) => code);
  const same = (/** @type {string[]} */ expected) => found.join("\n") === expected.join("\n");
  if (same([`i64.const ${error(9001)}`])) return locals === "";

  if (found.length < 33) return false;
  const [amount, cap] = [found[0], found[32]].map((line) => line.split(" ")[1] ?? "");
  const host = (/** @type {string} */ call) =>
    `call ${imports.findIndex(({ module, name }) => HOST_CALLS[`${module}.${name}`] === call)}`;
  const key = found[16];
  const total = params; // a local of its own, after the arguments
  const expected = [
    // Refuse an amount that is not a small, non-negative i128 or u128.
    ...[`local.get ${amount}`, "i64.const 254", "i64.and", "i64.const 10", "i64.ne"],
    ...[`local.get ${amount}`, "i64.const 0", "i64.lt_s", "i32.or"],
    ...["if", `i64.const ${error(9002)}`, "return", "end"],
    // Add it to the counter, or to zero.
    ...[`local.get ${amount}`, "i64.const 8", "i64.shr_s"],
    ...[key, "i64.const 2", host("storage has?"), "i64.const 1", "i64.eq", "if (result i64)"],
    ...[key, "i64.const 2", host("storage get"), "i64.const 8", "i64.shr_s"],
    ...["else", "i64.const 0", "end", "i64.add", `local.tee ${total}`],
    // Refuse to go over the cap.
    ...[found[32], "i64.gt_s", "if", `i64.const ${error(9003)}`, "return", "end"],
    // Save the new total.
    ...[key, `local.get ${total}`, "i64.const 8", "i64.shl", "i64.const 11", "i64.or"],
    ...["i64.const 2", host("storage put"), "drop"],
    // Hand over to the function behind, with the arguments as they came.
    ...Array.from({ length: params }, (_, i) => `local.get ${i}`),
    `call ${next}`,
  ];
  return (
    same(expected) &&
    locals === "1 i64" &&
    Number(amount) < params &&
    /^the counter _clq\d{5}$/.test(listing[16].note) &&
    /^\d+$/.test(cap) &&
    BigInt(cap) < 1n << 55n
  );
}

const SYMBOL = "_0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Says what a constant stands for in Soroban, when it is an error or a name. @param {bigint} value */
function meaning(value) {
  const tag = value & 0xffn;
  const error = GUARD_ERRORS[Number(value >> 32n)];
  if (tag === 3n && error) return `error ${value >> 32n}, ${error.name}`;
  if (tag !== 14n || value < 1n << 40n) return "";
  let name = "";
  for (let rest = value >> 8n; rest > 0n; rest >>= 6n) name = SYMBOL[Number(rest & 63n) - 1] + name;
  return `the counter ${name}`;
}
