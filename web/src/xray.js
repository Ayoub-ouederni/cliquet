// @ts-check
/** Shows what a patch changed in a contract, byte by byte. */
import { anatomy, compare } from "../../client/wasm.js";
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
function inWords({ listing, door }) {
  if (listing.length === 1) return `It refuses every call. The original ${door} is never reached.`;
  const total =
    listing[listing.findIndex(({ code }) => code === "i64.gt_s") - 1].code.split(" ")[1];
  return `It reads the amount and adds what already went out. Above ${count(Number(total))} units it refuses. Otherwise it writes down the new total and calls the next function with the same arguments.`;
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
