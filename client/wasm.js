// @ts-check
/**
 * Reads Wasm modules to show what a patch changed. This is a second reading,
 * written apart from the patch engine, so that a mistake in the engine cannot
 * hide itself.
 */
import { CLOSED, disassemble, recognise } from "./guards.js";
import { Reader } from "./reader.js";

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
 * @property {{ address: number, bytes: Uint8Array }[]} data what the memory starts with
 */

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
    data: [],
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
    if (id === 11) readData(r, found);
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

/** Keeps the pieces that have a fixed address. @param {Reader} r @param {Anatomy} found */
function readData(r, found) {
  for (let n = r.number(); n > 0; n--) {
    // 0x41 is a constant, 0x0b the end of it.
    if (r.number() !== 0 || r.byte() !== 0x41) return;
    const address = Number(r.signed());
    if (r.byte() !== 0x0b) return;
    const size = r.number();
    found.data.push({ address, bytes: r.bytes.subarray(r.at, r.at + size) });
    r.at += size;
  }
}

/** Reads a text in memory. @param {Anatomy["data"]} data @returns {import("./guards.js").Memory} */
const memoryOf = (data) => (address, size) => {
  const piece = data.findLast(
    (piece) => piece.address <= address && address + size <= piece.address + piece.bytes.length,
  );
  if (!piece) return null;
  const from = address - piece.address;
  return new TextDecoder().decode(piece.bytes.subarray(from, from + size));
};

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
 * @property {Uint8Array} bytes @property {import("./guards.js").Line[]} listing
 * @property {import("./rules.js").Rule | null} rule what it does, read from its instructions
 * @property {number} arg the argument it looks at
 */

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
  const memory = memoryOf(b.data);
  const guards = b.functions.slice(a.functions.length).map(({ index, start, end }) => {
    const bytes = after.subarray(start, end);
    const body = disassemble(bytes, b.imports, callee);
    const known = recognise(body, b.params[typeOf(index)], b.imports, memory);
    const { listing, next } = body;
    if (!known || next >= index) surprises.push("An added function does what no guard does.");
    return {
      index,
      door: "",
      bytes,
      listing,
      next,
      rule: known?.rule ?? null,
      arg: known?.arg ?? 0,
    };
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
