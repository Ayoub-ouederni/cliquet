// @ts-check
/** The paper trail: one receipt per transaction, the newest first. */
import { h, link, short } from "./dom.js";

export class Receipts {
  /** @param {HTMLElement} tray @param {import("../../client/network.js").Network} network */
  constructor(tray, network) {
    this.tray = tray;
    this.network = network;
    this.sent = 0;
    this.refused = 0;
    tray.replaceChildren();
  }

  /** @param {string} who @param {string} what */
  open(who, what) {
    const stamp = h("strong", { className: "stamped" }, "…");
    const proof = h("span", { className: "proof" }, "sending");
    const why = h("span", { className: "why" });
    const slip = h(
      "li",
      { className: "receipt waiting" },
      h("span", { className: "who" }, who),
      h("span", { className: "what" }, what),
      why,
      h("span", { className: "foot" }, stamp, proof),
    );
    this.tray.prepend(slip);
    this.tray.scrollTo({ left: 0, behavior: "smooth" });
    const settle = (/** @type {string} */ mark, /** @type {string} */ text) => {
      slip.classList.remove("waiting");
      slip.classList.add(mark);
      stamp.textContent = text;
    };
    const prove = (/** @type {string} */ hash) => {
      proof.replaceChildren(link(this.network.link("tx", hash), short(hash)));
    };
    return {
      /** @param {{ hash: string, fee: bigint, overtaken?: string | null }} receipt */
      accept: ({ hash, fee, overtaken }) => {
        this.sent += 1;
        settle("ok", "OK");
        prove(hash);
        const xlm = Number(fee) / 1e7;
        why.replaceChildren(`Fee ${xlm < 0.01 ? xlm.toPrecision(1) : xlm.toFixed(2)} XLM`);
        if (overtaken) {
          const first = link(this.network.link("tx", overtaken), "first try");
          why.append(". A patch overtook the ", first, ".");
        }
      },
      /** @param {{ name: string, meaning: string }} reason */
      refuse: ({ name, meaning }) => {
        this.sent += 1;
        this.refused += 1;
        settle("no", "REFUSED");
        why.replaceChildren(h("b", {}, name), ` ${meaning}`);
        proof.textContent = "recording";
      },
      /** @param {string} hash the refusal, on the ledger */
      prove,
      /** The refusal was real, but the ledger kept no trace of it. */
      lose: () => {
        this.sent -= 1;
        this.refused -= 1;
        proof.textContent = "not recorded";
      },
      /** @param {string} message */
      fail: (message) => {
        settle("failed", "FAILED");
        why.textContent = message;
        proof.textContent = "";
      },
    };
  }
}
