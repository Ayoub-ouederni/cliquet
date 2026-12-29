// @ts-check
/**
 * "Try your contract": reads a contract from the test network or from a file,
 * says whether it can adopt Cliquet, and builds the patch in this tab. It
 * sends nothing.
 */
import { StrKey } from "@stellar/stellar-sdk";
import { hex, sha256 } from "../../client/cliquet.js";
import { CannotPatch } from "../../client/engine.js";
import {
  amountOf,
  functions,
  listOf,
  pairOf,
  REASONS,
  signature,
  upgradeOf,
} from "../../client/inspect.js";
import {
  cap,
  capPer,
  CLOSE,
  distinct,
  ledgers,
  lengthOf,
  seconds,
  without,
} from "../../client/rules.js";
import { Network, TESTNET } from "../../client/network.js";
import REAL from "../../tests/real/contracts.json" with { type: "json" };
import { $, count, fill, h, link, short } from "./dom.js";
import { download } from "./story.js";
import { xray } from "./xray.js";

/** @typedef {import("../../client/inspect.js").Fn} Fn */
/** @typedef {import("../../client/rules.js").Rule} Rule */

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
    const way = upgradeOf(all);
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
      { id: "door", onchange: () => choose() },
      all.map((f) =>
        h("option", { value: f.name, selected: f === (guess ?? all[0]) }, signature(f)),
      ),
    );
    const choice = h("select", { id: "door-rule", onchange: () => build() });
    const total = h("input", {
      type: "number",
      min: "0",
      value: "1000000000",
      ariaLabel: "Total, in the smallest unit of the token",
      oninput: () => build(),
    });
    const refused = h("input", {
      type: "number",
      min: "0",
      value: "4",
      ariaLabel: "The number to refuse",
      oninput: () => build(),
    });
    const details = h("span", {});
    const result = h("div", { className: "result" });
    const chosen = () => /** @type {Fn} */ (all.find((f) => f.name === door.value));

    /** The rules that make sense for the function, by what the menu says. */
    const rulesFor = (/** @type {Fn} */ f) => {
      const [amount, pair, list] = [amountOf(f), pairOf(f), listOf(f)];
      const units = () => BigInt(total.value);
      const adds = () => ["It adds up the argument ", h("code", {}, amount?.name ?? ""), ". "];
      const capped = [" at ", total, " units"];
      /** @type {Record<string, { arg: number, rule: () => Rule, details?: any[], note?: () => any[] }>} */
      const rules = { "close it": { arg: 0, rule: () => CLOSE } };
      if (amount) {
        const { i: arg } = amount;
        rules["cap the total"] = { arg, rule: () => cap(units()), details: capped, note: adds };
        const day = [seconds(86_400), ledgers(17_280)].find((period) =>
          can(f, capPer(1n, period), arg),
        );
        if (day) {
          const label = `cap it per ${lengthOf(day)}`;
          rules[label] = { arg, rule: () => capPer(units(), day), details: capped, note: adds };
        }
      }
      if (pair && can(f, distinct(pair[1]), pair[0])) {
        const [a, b] = pair.map((i) => f.inputs[i].name);
        rules[`refuse when ${a} is ${b}`] = { arg: pair[0], rule: () => distinct(pair[1]) };
      }
      for (const kind of list?.kinds ?? []) {
        if (!list || !can(f, without(kind, 0), list.i)) continue;
        rules[`refuse any item whose ${kind} is`] = {
          arg: list.i,
          rule: () => without(kind, Number(refused.value)),
          details: [" ", refused],
        };
      }
      return rules;
    };
    const can = (/** @type {Fn} */ f, /** @type {Rule} */ rule, /** @type {number} */ arg) => {
      try {
        return engine.patch(code, [{ function: f.name, arg }], rule, 0).length > 0;
      } catch (e) {
        if (e instanceof CannotPatch) return false;
        throw e;
      }
    };

    /** Offers what the chosen function allows, and keeps the rule if it can. */
    const choose = () => {
      const before = choice.value;
      const labels = Object.keys(rulesFor(chosen()));
      fill(
        choice,
        labels.map((label) => h("option", { value: label }, label)),
      );
      choice.value = labels.includes(before) ? before : labels[0];
      build();
    };
    const build = () => {
      const { arg, rule, details: words, note } = rulesFor(chosen())[choice.value];
      fill(details, words);
      if (words && ![total, refused].every((input) => /^\d+$/.test(input.value)))
        return fill(result, h("p", {}, "Type a number."));
      try {
        const patched = engine.patch(code, [{ function: door.value, arg }], rule(), 0);
        fill(
          result,
          xray(code, patched),
          h(
            "p",
            { className: "small" },
            `${patched.length - code.length} bytes more. `,
            note?.(),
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
    choose();
    if (guess) {
      choice.value = "cap the total";
      build();
    }
    return h(
      "div",
      { className: "workshop" },
      h("p", {}, "Someone attacks ", door, " and the guardian decides to ", choice, details, "."),
      result,
    );
  }
}
