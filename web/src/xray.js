// @ts-check
/** Shows what a patch changed in a contract, byte by byte. */
import { anatomy, compare } from "../../client/wasm.js";
import { lengthOf } from "../../client/rules.js";
import { count, h } from "./dom.js";

/**
 * Every function of the contract as a block as wide as its bytes, and the
 * guards as red blocks after them.
 * @param {Uint8Array} after @param {number} untouched @param {{ door: string }[]} added
 */
function strip(after, untouched, added) {
  const { functions } = anatomy(after);
  const blocks = functions.map((f, i) => {
    const guard = added[i - untouched];
    const size = f.end - f.start;
    return h("i", {
      className: guard ? "guard" : "",
      style: `flex-grow:${Math.max(size, 12)}`,
      title: guard ? `New: the guard of ${guard.door}, ${size} bytes` : `Unchanged, ${size} bytes`,
    });
  });
  const className = blocks.length > 120 ? "strip dense" : "strip";
  return h("div", { className, role: "img", ariaLabel: "The functions, in order" }, blocks);
}

/** What a guard does, in a sentence. @param {import("../../client/wasm.js").Guard} guard */
function inWords({ rule, door }) {
  const otherwise = "Otherwise it calls the next function with the same arguments.";
  switch (rule?.tag) {
    case "Close":
      return `It refuses every call. The original ${door} is never reached.`;
    case "Cap":
      return `It reads the amount and adds what already went out. Above ${count(Number(rule.values[0]))} units it refuses. Otherwise it writes down the new total and calls the next function with the same arguments.`;
    case "CapPer": {
      const [total, period] = rule.values;
      return `It reads the time and lets the old count go down, by ${count(Number(total))} units per ${lengthOf(period)}. It adds the amount. Above ${count(Number(total))} units it refuses. Otherwise it writes down the new count and the time, and calls the next function with the same arguments.`;
    }
    case "Distinct":
      return `It compares two arguments. If they are the same, it refuses. ${otherwise}`;
    case "Without":
      return `It reads the list, item by item. If one has ${rule.values[0]} ${rule.values[1]}, it refuses. ${otherwise}`;
    default:
      return "This is none of the guards there are.";
  }
}

/** The instructions of one guard. @param {import("../../client/wasm.js").Guard} guard @param {string} name */
function listing(guard, name) {
  return h(
    "details",
    { className: "listing", open: false },
    h("summary", {}, h("code", {}, guard.door), ` ${name}, ${guard.bytes.length} bytes`),
    h("p", {}, inWords(guard)),
    h(
      "ol",
      {},
      guard.listing.map(({ depth, code, note }) =>
        h(
          "li",
          { style: `padding-left:${depth * 1.6}em` },
          h("code", {}, code),
          note && h("em", {}, note),
        ),
      ),
    ),
  );
}

/** @param {Uint8Array} before @param {Uint8Array} after */
export function xray(before, after) {
  const { untouched, added, surprises } = compare(before, after);
  const clean = surprises.length === 0;
  return h(
    "div",
    { className: "xray" },
    strip(after, untouched, added),
    h(
      "p",
      { className: "legend" },
      h("span", { className: "same" }, `${count(untouched)} functions, identical to the byte`),
      h(
        "span",
        { className: "new" },
        `${added.length} ${added.length === 1 ? "guard" : "guards"} added`,
      ),
    ),
    clean
      ? null
      : h("p", { className: "surprise" }, "This is more than a patch: ", surprises.join(" ")),
    added.map((guard) => {
      const same = added.filter(({ door }) => door === guard.door);
      return listing(guard, same.length > 1 ? `guard ${same.indexOf(guard) + 1}` : "guard");
    }),
  );
}
