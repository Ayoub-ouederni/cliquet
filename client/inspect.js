// @ts-check
/** What a contract's published interface tells about guarding it. */
import { contract } from "@stellar/stellar-sdk";
import { distinct } from "./rules.js";

/**
 * @typedef {object} Input
 * @property {string} name
 * @property {string} type
 * @property {string[]} kinds for a list of structures, their fields that hold a `u32`
 */
/** @typedef {{ name: string, inputs: Input[] }} Fn */
/** @typedef {import("./rules.js").Rule} Rule */

/** Why the engine may decline, in words. @type {Record<string, string>} */
export const REASONS = {
  MalformedCode: "This code cannot be read, or is over 128 KB.",
  UnknownFunction: "The contract has no function of that name.",
  DuplicateDoor: "The same function is named twice.",
  BadDoorCount: "A patch covers 1 to 8 functions.",
  UnsupportedSignature: "This function has a signature a guard cannot stand in for.",
  NoSuchArgument: "The function has no argument at that position, or not two different ones.",
  NoStorage: "This contract never uses storage, so a cap has nowhere to count. Closing works.",
  BadCap: "This total is too large, or negative.",
  BadPeriod: "A period is at least 1, and at most 366 days of seconds.",
  NoClock:
    "This contract never reads that clock, so a guard cannot either. Another one may do: seconds, or ledgers.",
  NoComparison: "This contract never compares two values, so a guard cannot either.",
  NoLists: "This contract never reads a list of structures, so a guard cannot either.",
  UnknownField: "This contract knows no field of that name.",
};

/** A name as Stellar allows them. A contract can write anything in its own description. */
const NAME = /^\w{1,32}$/;

/** The functions anyone can call. @param {Uint8Array} wasm @returns {Fn[]} */
export function functions(wasm) {
  const spec = contract.Spec.fromWasm(wasm);
  const type = (/** @type {any} */ t) =>
    t.type.replace("scSpecType", "") + (t.type === "scSpecTypeBytesN" ? `<${t.bytesN.n}>` : "");
  const kinds = (/** @type {any} */ t) => {
    const item = t.type === "scSpecTypeVec" ? t.vec.elementType : null;
    if (item?.type !== "scSpecTypeUdt") return [];
    const entry = /** @type {any} */ (spec.findEntry(String(item.udt.name)));
    return (entry.udtStructV0?.fields ?? [])
      .filter((/** @type {any} */ field) => field.type.type === "scSpecTypeU32")
      .map((/** @type {any} */ field) => String(field.name));
  };
  return spec
    .funcs()
    .map((f) => ({
      name: String(f.name),
      inputs: f.inputs.map((i) => ({
        name: String(i.name).replace(/\W/g, "_"),
        type: type(i.type),
        kinds: kinds(i.type),
      })),
    }))
    .filter(({ name }) => NAME.test(name) && !name.startsWith("__"));
}

/** @param {Fn} f */
export const signature = ({ name, inputs }) => `${name}(${inputs.map((i) => i.name).join(", ")})`;

/** The function that replaces the contract's code, if it takes the hash first. @param {Fn[]} all */
export const upgradeOf = (all) =>
  all.find(
    ({ name, inputs }) =>
      /upgrade|wasm|code|migrate/i.test(name) && inputs[0]?.type === "BytesN<32>",
  );

/** Where the amount is, if there is one. @param {Fn} f */
export function amountOf({ inputs }) {
  const numbers = inputs.flatMap((input, i) => (input.type === "I128" ? [{ ...input, i }] : []));
  return numbers.find(({ name }) => name.startsWith("amount")) ?? numbers[0];
}

/** Two addresses that should not be the same, if there are any: a swap has two tokens. @param {Fn} f */
export function pairOf({ inputs }) {
  const tokens = inputs.flatMap(({ name, type }, i) =>
    type === "Address" && /token|asset/i.test(name) ? [i] : [],
  );
  return tokens.length === 2 ? /** @type {[number, number]} */ (tokens) : null;
}

/** The list of requests, if the function takes one. @param {Fn} f */
export function listOf({ inputs }) {
  const i = inputs.findIndex(({ kinds }) => kinds.length > 0);
  return i < 0 ? null : { i, kinds: inputs[i].kinds };
}

/** @param {Fn[]} all @param {string} name */
function find(all, name) {
  const found = all.find((f) => f.name === name);
  if (found) return found;
  const names = all.map((f) => f.name).join(", ");
  throw new Error(`There is no function ${name}. There are: ${names}.`);
}

/** Where an argument is, from its name or its position. @param {Fn} f @param {string} text */
function position({ inputs }, text) {
  const at = /^\d+$/.test(text) ? Number(text) : inputs.findIndex(({ name }) => name === text);
  return inputs[at] ? at : -1;
}

/**
 * A door, from `borrow` or, to say which argument the rule looks at,
 * `borrow:amount` or `borrow:1`.
 * @param {Fn[]} all @param {string} text @param {Rule} rule
 * @returns {import("./cliquet.js").Door}
 */
export function door(all, text, rule) {
  const [name, given] = text.split(":");
  const f = find(all, name);
  if (rule.tag === "Close") return { function: name, arg: 0 };
  const list = rule.tag === "Without";
  const guess = list ? listOf(f)?.i : amountOf(f)?.i;
  const at = given === undefined ? (guess ?? -1) : position(f, given);
  if (f.inputs[at]?.type !== (list ? "Vec" : "I128")) {
    const what = list ? "the list" : "the amount";
    throw new Error(
      `${signature(f)}: say which argument is ${what}, by name or from 0, as in ${name}:1.`,
    );
  }
  return { function: name, arg: at };
}

/**
 * Doors on which two arguments must differ, from texts such as
 * `swap:token_in:token_out` or, when there are only two tokens, `swap`.
 * @param {Fn[]} all @param {string[]} texts
 * @returns {{ rule: Rule, doors: import("./cliquet.js").Door[] }}
 */
export function pairs(all, texts) {
  const found = texts.map((text) => {
    const [name, ...given] = text.split(":");
    const f = find(all, name);
    const [a, b] = given.length === 2 ? given.map((arg) => position(f, arg)) : (pairOf(f) ?? []);
    if (!(a >= 0 && b >= 0)) {
      throw new Error(
        `${signature(f)}: say which two arguments must differ, as in ${name}:token_in:token_out.`,
      );
    }
    return { function: name, arg: a, other: b };
  });
  const [{ other }] = found;
  if (found.some((door) => door.other !== other))
    throw new Error("The second argument is at the same place in every function of one patch.");
  return {
    rule: distinct(other),
    doors: found.map(({ function: f, arg }) => ({ function: f, arg })),
  };
}

/**
 * The functions a patch leaves open although they may lead to the same money,
 * as `borrow_to` does next to `borrow`: they take the arguments its rule looks
 * at or, for a rule about an amount or about everything, the same addresses.
 * Names cannot tell for sure.
 * @param {Fn[]} all @param {import("./cliquet.js").Door[]} doors @param {Rule} rule
 */
export function leftOpen(all, doors, rule) {
  const guarded = new Set(doors.map((door) => door.function));
  const names = (/** @type {Input[]} */ inputs) => inputs.map((input) => input.name);
  const takes = (/** @type {Fn} */ f, /** @type {string[]} */ wanted) =>
    wanted.length > 0 && wanted.every((name) => names(f.inputs).includes(name));
  const alike = (/** @type {Fn} */ f) =>
    doors.some(({ function: name, arg }) => {
      const { inputs } = find(all, name);
      const people = names(inputs.filter(({ type }) => type === "Address"));
      if (rule.tag === "Close") return takes(f, people);
      if (rule.tag === "Distinct") return takes(f, names([inputs[arg], inputs[rule.values[0]]]));
      if (takes(f, names([inputs[arg]]))) return true;
      return rule.tag !== "Without" && Boolean(amountOf(f)) && takes(f, people);
    });
  return all.filter((f) => !guarded.has(f.name) && alike(f)).map((f) => f.name);
}
