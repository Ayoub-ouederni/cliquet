// @ts-check
/** What a contract's published interface tells about guarding it. */
import { contract } from "@stellar/stellar-sdk";

/** @typedef {{ name: string, inputs: { name: string, type: string }[] }} Fn */

/** Why the engine may decline, in words. @type {Record<string, string>} */
export const REASONS = {
  MalformedCode: "This code cannot be read, or is over 128 KB.",
  UnknownFunction: "The contract has no function of that name.",
  DuplicateDoor: "The same function is named twice.",
  BadDoorCount: "A patch covers 1 to 8 functions.",
  UnsupportedSignature: "This function has a signature a guard cannot stand in for.",
  NoSuchArgument: "The function has no argument at that position.",
  NoStorage: "This contract never uses storage, so a cap has nowhere to count. Closing works.",
  BadCap: "This total is too large, or negative.",
};

/** The functions anyone can call. @param {Uint8Array} wasm @returns {Fn[]} */
export function functions(wasm) {
  const type = (/** @type {any} */ t) =>
    t.type.replace("scSpecType", "") + (t.type === "scSpecTypeBytesN" ? `<${t.bytesN.n}>` : "");
  return contract.Spec.fromWasm(wasm)
    .funcs()
    .map((f) => ({
      name: String(f.name),
      inputs: f.inputs.map((i) => ({ name: String(i.name), type: type(i.type) })),
    }))
    .filter(({ name }) => !name.startsWith("__"));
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

/**
 * A door, from `borrow` or, to say which argument is the amount, `borrow:1`.
 * @param {Fn[]} all @param {string} text @param {boolean} counted whether the amount matters
 * @returns {import("./cliquet.js").Door}
 */
export function door(all, text, counted) {
  const [name, position] = text.split(":");
  const found = all.find((f) => f.name === name);
  if (!found)
    throw new Error(
      `There is no function ${name}. There are: ${all.map((f) => f.name).join(", ")}.`,
    );
  if (!counted) return { function: name, amount_arg: 0 };
  const at = position === undefined ? amountOf(found)?.i : Number(position);
  if (at === undefined || found.inputs[at]?.type !== "I128") {
    throw new Error(
      `${signature(found)}: say which argument is the amount, from 0, as in ${name}:1.`,
    );
  }
  return { function: name, amount_arg: at };
}
