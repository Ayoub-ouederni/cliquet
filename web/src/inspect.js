// @ts-check
/**
 * "Try your contract": reads a contract from the test network or from a file,
 * says whether it can adopt Cliquet, and builds the patch in this tab. It
 * sends nothing.
 */
import { contract, StrKey } from "@stellar/stellar-sdk";
import { cap, CLOSE, hex, sha256 } from "../../client/cliquet.js";
import { CannotPatch } from "../../client/engine.js";
import { Network, TESTNET } from "../../client/network.js";
import REAL from "../../tests/real/contracts.json" with { type: "json" };
import { $, count, fill, h, link, short } from "./dom.js";
import { download } from "./story.js";
import { xray } from "./xray.js";

/** @typedef {{ name: string, inputs: { name: string, type: string }[] }} Fn */

/** What the engine may answer, in words. @type {Record<string, string>} */
const REASONS = {
  MalformedCode: "This code cannot be read, or is over 128 KB.",
  UnsupportedSignature: "This function has a signature a guard cannot stand in for.",
  NoStorage: "This contract never uses storage, so a cap has nowhere to count. Closing works.",
  BadCap: "This total is too large.",
};

/** @param {Uint8Array} wasm @returns {Fn[]} */
function functions(wasm) {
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

/** The function that replaces the contract's code, if it takes the hash first. @param {Fn[]} all */
const upgrade = (all) =>
  all.find(
    ({ name, inputs }) =>
      /upgrade|wasm|code|migrate/i.test(name) && inputs[0]?.type === "BytesN<32>",
  );

/** @param {Fn} f */
const signature = ({ name, inputs }) => `${name}(${inputs.map((i) => i.name).join(", ")})`;

/** Where the amount is, if there is one. @param {Fn} f */
function amountOf({ inputs }) {
  const numbers = inputs.flatMap((input, i) => (input.type === "I128" ? [{ ...input, i }] : []));
  return numbers.find(({ name }) => name.startsWith("amount")) ?? numbers[0];
}

/** @param {import("../../client/engine.js").Engine} engine @param {Uint8Array} sample the demo vault */
export function setUpInspector(engine, sample) {
  const network = new Network(TESTNET);
  const address = $("#address");
  const report = $("#report");
  let turn = 0;

  /** @param {string} title @param {string | null} id @param {() => Promise<Uint8Array>} read */
  const inspect = async (title, id, read) => {
    const mine = ++turn;
    fill(report, h("p", { className: "loading" }, `Reading ${title}…`));
    try {
      const code = await read();
      const all = functions(code);
      if (mine === turn) fill(report, describe(title, id, code, all));
    } catch (e) {
      console.error(e);
      if (mine !== turn) return;
      const words = /** @type {Error} */ (e).message;
      const offline = e instanceof TypeError || /network|fetch/i.test(words);
      fill(
        report,
        h(
          "p",
          { className: "trouble" },
          offline
            ? "The test network does not answer. You can still open a .wasm file."
            : `This does not read as a Soroban contract: ${words}`,
        ),
      );
    }
  };
  const byAddress = (/** @type {string} */ id, title = short(id)) => {
    address.value = id;
    return inspect(title, id, () => network.codeOf(id));
  };

  $("#lookup").addEventListener("submit", (/** @type {Event} */ event) => {
    event.preventDefault();
    const id = address.value.trim();
    if (StrKey.isValidContract(id)) byAddress(id);
    else
      fill(
        report,
        h(
          "p",
          { className: "trouble" },
          "A contract address is C followed by 55 letters and digits.",
        ),
      );
  });
  $("#file").addEventListener("change", (/** @type {any} */ event) => {
    const [file] = event.target.files;
    if (file) inspect(file.name, null, async () => new Uint8Array(await file.arrayBuffer()));
  });
  fill(
    $("#real"),
    h(
      "button",
      { onclick: () => inspect("the demo vault", null, async () => sample) },
      "Our demo vault",
    ),
    REAL.map(({ what, address }) => h("button", { onclick: () => byAddress(address, what) }, what)),
  );

  /** @param {string} title @param {string | null} id @param {Uint8Array} code @param {Fn[]} all */
  function describe(title, id, code, all) {
    const way = upgrade(all);
    const verdict = way
      ? [
          h("strong", { className: "yes" }, "It can adopt Cliquet as it is."),
          " It has ",
          h("code", {}, signature(way)),
          ", and that is all it takes. Its code stays the same, to the byte, until a guardian turns the crank.",
        ]
      : [
          h("strong", { className: "not" }, "It cannot adopt Cliquet as it is."),
          " No function of it takes the hash of new code, so what is deployed cannot be patched. The next version can be deployed straight into a fleet.",
        ];
    return h(
      "div",
      {},
      h(
        "h3",
        {},
        title,
        h(
          "small",
          {},
          `${count(code.length)} bytes, ${all.length} functions `,
          id && link(network.link("contract", id), short(id)),
        ),
      ),
      h("p", { className: "verdict" }, verdict),
      workshop(code, all),
    );
  }

  /** @param {Uint8Array} code @param {Fn[]} all */
  function workshop(code, all) {
    const guess = all.find(
      (f) => /borrow|withdraw|burn|swap|transfer|claim/.test(f.name) && amountOf(f),
    );
    const door = h(
      "select",
      { id: "door", onchange: () => build() },
      all.map((f) =>
        h("option", { value: f.name, selected: f === (guess ?? all[0]) }, signature(f)),
      ),
    );
    const rule = h(
      "select",
      { id: "door-rule", onchange: () => build() },
      h("option", { value: "close" }, "close it"),
      h("option", { value: "cap" }, "cap the total"),
    );
    const total = h("input", {
      type: "number",
      min: "0",
      value: "1000000000",
      ariaLabel: "Total, in the smallest unit of the token",
      oninput: () => build(),
    });
    const units = h("span", {}, " at ", total, " units");
    const result = h("div", { className: "result" });
    const build = () => {
      const chosen = /** @type {Fn} */ (all.find((f) => f.name === door.value));
      const amount = amountOf(chosen);
      const capOption = /** @type {HTMLOptionElement} */ (rule.options[1]);
      capOption.disabled = !amount;
      if (!amount) rule.value = "close";
      const capped = rule.value === "cap";
      units.hidden = !capped;
      if (capped && !/^\d+$/.test(total.value)) return fill(result, h("p", {}, "Type a total."));
      try {
        const doors = [{ function: chosen.name, amount_arg: amount?.i ?? 0 }];
        const patched = engine.patch(code, doors, capped ? cap(BigInt(total.value)) : CLOSE, 0);
        fill(
          result,
          xray(code, patched),
          h(
            "p",
            { className: "small" },
            `${patched.length - code.length} bytes more. `,
            capped && ["It adds up the argument ", h("code", {}, amount?.name ?? ""), ". "],
            "Hash: ",
            h("code", {}, short(hex(sha256(patched)), 8, 6)),
            " ",
            download(patched, "patched.wasm"),
          ),
        );
      } catch (e) {
        if (!(e instanceof CannotPatch)) throw e;
        fill(result, h("p", { className: "trouble" }, REASONS[e.message] ?? e.message));
      }
    };
    if (guess) rule.value = "cap";
    build();
    return h(
      "div",
      { className: "workshop" },
      h("p", {}, "Someone attacks ", door, " and the guardian decides to ", rule, units, "."),
      result,
    );
  }
}
