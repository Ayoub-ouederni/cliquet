// @ts-check
/**
 * The visit, chapter by chapter: thief, guardian, thief again, guardian gone
 * bad, then the morning. Every button is a real call to the network.
 */
import { Bank, inXlm, LENDING_DOORS, units, WITHDRAW_DOOR } from "../../client/bank.js";
import { cap, CLOSE, hex, sha256 } from "../../client/cliquet.js";
import { Refused, sleep } from "../../client/network.js";
import { sameBytes } from "../../client/wasm.js";
import { count, fill, h, short } from "./dom.js";
import { portrait } from "./scene/people.js";
import { xray } from "./xray.js";

/** @typedef {import("./scene/scene.js").Scene} Scene */
/** @typedef {import("./receipts.js").Receipts} Receipts */
/** @typedef {import("../../client/cliquet.js").Contract} Contract */
/** @typedef {import("@stellar/stellar-sdk").Keypair} Keypair */
/** @typedef {{ name: string, meaning: string }} Reason */
/** @typedef {{ value: any } | { refused: Reason }} Outcome */

/**
 * @typedef {object} Stage
 * @property {import("../../client/network.js").Network} network
 * @property {any} deployed
 * @property {Record<"cliquet" | "cliquet_playground" | "demo_vault" | "demo_vault_fixed", Uint8Array>} wasm
 * @property {import("../../client/engine.js").Engine} engine
 * @property {Scene} scene @property {Receipts} receipts
 * @property {HTMLElement} panel @property {HTMLElement} sheet
 * @property {number} delay seconds before the signers' decisions apply
 * @property {(() => void) | null} practice starts over on the practice network, if this is another
 */

const SOURCE =
  "https://pro.edgex.exchange/en-US/news/article/stellar-tvl-falls-after-blend-exploit";
const DEPOSIT = 2_500;
const LOOT = 300;
const NAMES = { borrow: "Loans", borrow_to: "For a friend" };

const CHAPTERS = [
  { who: "hen", title: "3 a.m.", run: "opening" },
  { who: "raccoon", title: "You are the thief", run: "theft" },
  { who: "dog", title: "You are the guardian", run: "emergency" },
  { who: "raccoon", title: "The thief comes back", run: "comeback" },
  { who: "rogue", title: "The guardian goes bad", run: "betrayal" },
  { who: "dog", title: "What changed in the code", run: "comparison" },
  { who: "tortoise", title: "The signers wake up", run: "morning" },
  { who: "hen", title: "9 a.m.", run: "recap" },
];

export class Story {
  /** Opened in the first chapter. @type {Bank} */
  bank;
  /** The code of the vaults before the first patch. @type {Uint8Array} */
  before;
  /** The chapter being played. @type {number} */
  chapter;

  /** @param {Stage} stage */
  constructor(stage) {
    this.stage = stage;
    this.busy = false;
    this.over = false;
    /**
     * The refusals being recorded, by account and by contract. An account sends one
     * transaction at a time, and a refusal must reach a contract before what comes next
     * changes its answer.
     * @type {Map<string, Promise<void>>}
     */
    this.lines = new Map();
    this.guards = 0;
    /** @type {HTMLElement[]} */
    this.bodies = [];
    const chapters = CHAPTERS.map(({ who, title }, i) => {
      const body = h("div", { className: "body" });
      this.bodies.push(body);
      return h(
        "li",
        {},
        h("h2", {}, h("span", { className: "face", innerHTML: portrait(who) }), title),
        body,
      );
    });
    this.list = h("ol", { className: "chapters" }, chapters);
    fill(stage.panel, this.list);
    this.go(0);
  }

  /** Leaves this visit, when the visitor starts another. */
  stop() {
    this.over = true;
    this.stage.sheet.hidden = true;
  }

  /** @param {number} chapter */
  go(chapter) {
    this.chapter = chapter;
    [...this.list.children].forEach((li, i) => {
      li.className = i < chapter ? "past" : i === chapter ? "now" : "next";
    });
    this.stage.sheet.hidden = true;
    const run = /** @type {"opening"} */ (CHAPTERS[chapter].run);
    fill(this.bodies[chapter], this[run]());
    const small = matchMedia("(max-width: 1080px)").matches;
    if (chapter > 0) {
      this.list.children[chapter].scrollIntoView({
        block: small ? "start" : "nearest",
        behavior: "smooth",
      });
    }
  }

  next = () => this.go(this.chapter + 1);

  // Pieces of a chapter.

  /**
   * A button that does something on the network, with room for what came out.
   * @param {string} label @param {() => Promise<import("./dom.js").Child | import("./dom.js").Child[]>} action
   * @param {{ main?: boolean, again?: () => string | null }} [options] `again` gives the next
   *   label when the move can be played again
   */
  move(label, action, { main = false, again } = {}) {
    const out = h("p", { className: "out", ariaLive: "polite" });
    const button = h("button", { className: main ? "main" : "", onclick: () => play() }, label);
    const play = async () => {
      if (this.busy) return;
      this.#setBusy(true);
      button.classList.add("working");
      fill(out);
      try {
        const words = await action();
        fill(out, words);
        const following = again?.() ?? null;
        button.dataset.done = following ? "" : "yes";
        if (following) button.textContent = following;
      } catch (e) {
        console.error(e);
        out.append(
          h("span", { className: "trouble" }, `${/** @type {Error} */ (e).message} Try again.`),
        );
      } finally {
        button.classList.remove("working");
        this.#setBusy(false);
        this.#follow();
      }
    };
    return h("div", { className: "move" }, button, out);
  }

  /** Keeps what just appeared at the bottom of the chapter in sight. */
  #follow() {
    const { panel } = this.stage;
    const hidden =
      this.list.children[this.chapter].getBoundingClientRect().bottom -
      Math.min(panel.getBoundingClientRect().bottom, innerHeight);
    if (hidden <= 0) return;
    const scroller = panel.scrollHeight > panel.clientHeight ? panel : window;
    scroller.scrollBy({ top: hidden, behavior: "smooth" });
  }

  /** @param {string} label */
  onward(label) {
    return h("button", { className: "main onward", onclick: this.next }, label);
  }

  /** @param {boolean} busy */
  #setBusy(busy) {
    this.busy = busy;
    this.stage.panel.classList.toggle("busy", busy);
  }

  // The network.

  /**
   * Tries a call and writes its receipt. A refusal is an outcome like any
   * other: its name shows at once, and it is put on the ledger meanwhile.
   * @param {string} who @param {string} what @param {Contract} contract @param {string} fn
   * @param {object} args @param {Keypair} key @param {[string, object][]} views see `Contract.record`
   * @returns {Promise<Outcome>}
   */
  async attempt(who, what, contract, fn, args, key, views) {
    const slip = this.stage.receipts.open(who, what);
    const lines = [key.publicKey(), contract.id];
    try {
      await contract.read(fn, args);
      await Promise.all(lines.map((line) => this.lines.get(line)));
      const receipt = await contract.send(fn, args, key);
      slip.accept(receipt);
      return { value: receipt.value };
    } catch (e) {
      const { reason, code } = /** @type {any} */ (e);
      if (!(e instanceof Refused) || !reason) {
        slip.fail(/** @type {Error} */ (e).message);
        throw e;
      }
      slip.refuse(reason);
      const before = Promise.all(lines.map((line) => this.lines.get(line)));
      const recorded = before
        .then(() => contract.record(fn, args, key, views))
        .then((record) => {
          if (record.code !== code) throw new Error(`The ledger says ${record.code}.`);
          slip.prove(record.hash);
        })
        .catch((e) => {
          console.error("Could not record a refusal:", e);
          slip.lose();
        });
      for (const line of lines) this.lines.set(line, recorded);
      return { refused: reason };
    }
  }

  /** Reads the bank again and draws what is there. */
  async refresh() {
    const { code, vaults } = await this.bank.look();
    if (this.over) return;
    this.code = code;
    this.stage.scene.vaults(
      vaults.map(({ balance, left }) => ({
        balance: inXlm(balance),
        code,
        left: left === null ? null : inXlm(left),
      })),
      DEPOSIT,
    );
  }

  /** @param {"borrow" | "borrow_to"} door @param {number} vault @param {number} amount */
  async borrow(door, vault, amount) {
    const { scene } = this.stage;
    const { thief } = this.bank.people;
    const me = thief.publicKey();
    scene.look("loans");
    const args = { borrower: me, amount: units(amount), ...(door === "borrow_to" && { to: me }) };
    const [outcome] = await Promise.all([
      this.attempt(
        "Thief",
        `${door} ${count(amount)} XLM, vault ${vault + 1}`,
        this.bank.vaults[vault],
        door,
        args,
        thief,
        [
          ["debt_of", { who: me }],
          ["deposit_of", { who: me }],
        ],
      ),
      scene.thiefGoes(door),
    ]);
    if ("refused" in outcome) {
      scene.thiefBounces(door, outcome.refused.name);
    } else {
      await Promise.all([scene.money(vault, door), this.refresh()]);
      scene.thiefLeavesRich();
    }
    return outcome;
  }

  /**
   * @param {string} what @param {Uint8Array} code @param {import("../../client/cliquet.js").Door[]} doors
   * @param {import("../../client/cliquet.js").Rule} rule
   */
  patch(what, code, doors, rule) {
    const { cliquet, tag, people, vaults } = this.bank;
    const guardian = people.guardian;
    const args = {
      tag,
      guardian: guardian.publicKey(),
      code,
      doors,
      rule,
      witness: vaults[0].id,
    };
    return this.attempt("Guardian", what, cliquet, "emergency", args, guardian, this.#fleetViews());
  }

  /** @param {number} [proposal] @returns {[string, object][]} */
  #fleetViews(proposal) {
    const { tag } = this.bank;
    return [
      ["fleet", { tag }],
      ["live_code", { tag }],
      ...(proposal === undefined
        ? []
        : /** @type {[string, object][]} */ ([["proposal", { tag, id: proposal }]])),
    ];
  }

  // The chapters.

  opening() {
    const { scene, network, deployed, wasm, receipts, delay, practice } = this.stage;
    scene.reset();
    const instead = h("p", { className: "small" });
    const open = this.move(
      "Open my bank",
      async () => {
        const slip = receipts.open("Bank", "Open, with 2,500 XLM in each of 3 vaults");
        try {
          const { bank, receipt } = await Bank.create(network, deployed, wasm, {
            delay: BigInt(delay),
          });
          slip.accept(receipt);
          this.bank = bank;
          await this.refresh();
        } catch (e) {
          slip.fail(/** @type {Error} */ (e).message);
          if (practice) {
            fill(
              instead,
              "The test network and its faucet have bad days. The practice network never does: ",
              h("button", { className: "link", onclick: practice }, "play there instead"),
              ".",
            );
          }
          throw e;
        }
        scene.say("thief", "Nice and quiet tonight.");
        this.next();
        return null;
      },
      { main: true },
    );
    const where =
      network.settings.name === "testnet"
        ? "Every move is a real transaction on the Stellar test network, signed with throwaway keys made in this tab. The money is play money."
        : "You are on the practice network: the real Stellar engine, running in this tab, with no internet. The rules are the same, but nobody else can see your transactions.";
    return [
      h(
        "p",
        { className: "lead" },
        "Someone just found a hole in this bank’s contract, and its team is asleep.",
      ),
      h(
        "p",
        {},
        "Teams on Stellar have two buttons for this. One pauses everything, customers’ withdrawals included. The other can change anything, so it needs several people awake.",
      ),
      h(
        "p",
        {},
        "Cliquet is a third button. It lets one guardian cap or close a single function of a live contract, in one transaction, and do nothing else. Break in, lock up, then try to abuse the lock.",
      ),
      open,
      instead,
      h("p", { className: "small" }, where),
    ];
  }

  theft() {
    const { scene } = this.stage;
    const more = h("div");
    const steal = this.move(
      "Borrow 800 XLM from vault 1",
      async () => {
        scene.say(null);
        await this.borrow("borrow", 0, 800);
        scene.clock(187);
        fill(
          more,
          h(
            "p",
            {},
            "Nothing stops you from coming back until the vaults are empty. In August 2026 ",
            h(
              "a",
              { href: SOURCE, target: "_blank", rel: "noopener" },
              "an attacker took about $717,000",
            ),
            " from a pool behind Blend, on Stellar. Blend’s backstop was paused, and about $170 million left the network, most of it after the pause.",
          ),
          this.onward("Wake the guardian"),
        );
        return "800 XLM gone, against no deposit at all.";
      },
      { main: true },
    );
    return [
      h(
        "p",
        {},
        "This bank lends without checking that you deposited anything. That is the hole, left open on purpose. You have deposited nothing.",
      ),
      steal,
      more,
    ];
  }

  emergency() {
    const { scene, engine } = this.stage;
    scene.look("office");
    scene.guardian("awake");
    scene.say("guardian", "Huh? What? Who?");
    /** @type {Uint8Array | undefined} */
    let before;
    /** @type {Uint8Array | undefined} */
    let predicted;

    const doors = LENDING_DOORS.map((door) => ({
      door,
      box: h("input", { type: "checkbox", checked: true, onchange: () => predict() }),
    }));
    const rules = h(
      "select",
      { id: "rule", onchange: () => predict() },
      h("option", { value: "cap" }, "Cap the total at"),
      h("option", { value: "close" }, "Close them"),
    );
    const total = h("input", {
      id: "total",
      type: "number",
      required: true,
      min: "100",
      max: "1000",
      step: "100",
      value: "500",
      ariaLabel: "XLM in total",
      oninput: () => predict(),
    });
    const amount = h("span", { className: "amount" }, total, " XLM per vault");
    const forecast = h("p", { className: "forecast" }, "Reading the code from the network…");

    const chosen = () => doors.filter(({ box }) => box.checked).map(({ door }) => door);
    const rule = () => (rules.value === "close" ? CLOSE : cap(units(Math.round(+total.value))));
    const predict = () => {
      amount.hidden = rules.value === "close";
      const valid = chosen().length > 0 && (rules.value === "close" || total.checkValidity());
      crank.querySelector("button")?.toggleAttribute("disabled", !valid || !before);
      predicted = undefined;
      if (!before) return;
      if (!valid) {
        fill(
          forecast,
          chosen().length ? "Pick a total from 100 to 1,000, by hundreds." : "Pick a door.",
        );
        return;
      }
      predicted = engine.patch(before, chosen(), rule(), this.guards);
      fill(
        forecast,
        "The contract will write ",
        h("b", {}, `${predicted.length - before.length} bytes`),
        " of new code. Hash of the result, known in advance: ",
        h("code", {}, short(hex(sha256(predicted)), 8, 6)),
      );
    };
    const more = h("div");
    const crank = this.move(
      "Turn the crank",
      async () => {
        if (!before || !predicted) return null;
        scene.say(null);
        const picked = chosen();
        const chosenRule = rule();
        const what =
          chosenRule.tag === "Close"
            ? `Close ${picked.map((d) => d.function).join(" and ")}`
            : `Cap ${picked.map((d) => d.function).join(" + ")} at ${total.value} XLM`;
        const turning = scene.crank(2);
        const outcome = await this.patch(what, before, picked, chosenRule);
        await turning;
        if ("refused" in outcome) return `Refused: ${outcome.refused.name}.`;
        this.guards += 1;
        const names = picked.map((d) => d.function);
        scene.shutters(names, chosenRule.tag === "Close" ? 1 : 0.45);
        await this.refresh();
        this.before ??= before;
        const match = sameBytes(outcome.value, sha256(predicted));
        scene.clock(192);
        scene.look("vaults");
        scene.say("guardian", "It only turns one way.");
        fill(more, this.onward("Be the thief again"));
        fieldset.disabled = true;
        return [
          "Three vaults, one transaction. The hash on the network is ",
          h("code", {}, short(hex(outcome.value), 8, 6)),
          match ? ", exactly as predicted." : ", which is NOT what was predicted.",
        ];
      },
      { main: true },
    );
    const fieldset = h(
      "fieldset",
      {},
      h("legend", {}, "Which doors?"),
      doors.map(({ door, box }) =>
        h(
          "label",
          { className: "door" },
          box,
          h("code", {}, door.function),
          h("span", {}, door.function === "borrow" ? "loans" : "a loan paid to someone else"),
        ),
      ),
      h(
        "label",
        { className: "door locked" },
        h("input", { type: "checkbox", disabled: true }),
        h("code", {}, WITHDRAW_DOOR.function),
        h("span", {}, "protected when the bank opened"),
      ),
      h("div", { className: "rule" }, rules, amount),
    );
    this.bank.liveCode().then((code) => {
      before = code;
      predict();
    });
    predict();
    return [
      h(
        "p",
        {},
        "Your key opens nothing. It can only make a function refuse. The contract itself writes the patch, from the code it already runs.",
      ),
      fieldset,
      forecast,
      crank,
      more,
    ];
  }

  comeback() {
    const { scene } = this.stage;
    scene.guardian("awake");
    scene.look("loans");
    scene.say("thief", "Miss me?");
    const done = { refused: false, paid: false };
    const more = h("div");
    const check = () => {
      if (done.refused && done.paid && !more.firstChild) {
        fill(
          more,
          h(
            "p",
            {},
            "The cap is a running total. Asking for less, more often, or through the other door does not get around it.",
          ),
          this.onward("Now, steal the guardian’s key"),
        );
      }
    };
    /** @param {Outcome} outcome @param {string} ok */
    const words = (outcome, ok) => {
      if (!("refused" in outcome)) return ok;
      done.refused = true;
      check();
      return [h("b", {}, outcome.refused.name), ` ${outcome.refused.meaning}`];
    };
    let last = /** @type {Outcome} */ ({ value: null });
    return [
      h("p", {}, "Vault 2 is still full. Help yourself, as often as you like."),
      this.move(
        `Borrow ${LOOT} XLM from vault 2`,
        async () => {
          scene.say(null);
          last = await this.borrow("borrow", 1, LOOT);
          return words(last, "That fits under the cap. The vault counted it.");
        },
        { again: () => ("refused" in last ? null : `Borrow ${LOOT} more`) },
      ),
      this.move(`Send ${LOOT} XLM to a friend instead`, async () => {
        scene.say(null);
        const outcome = await this.borrow("borrow_to", 1, LOOT);
        return words(
          outcome,
          "This door let you through. A guard watches a door, not the room behind it, so a guardian has to name every way out.",
        );
      }),
      this.move("As a customer, withdraw 2,500 XLM", async () => {
        const { owner } = this.bank.people;
        scene.look("counter");
        scene.say("customer", "All of it, please.");
        const outcome = await this.attempt(
          "Customer",
          "withdraw 2,500 XLM, vault 3",
          this.bank.vaults[2],
          "withdraw",
          { to: owner.publicKey(), amount: units(DEPOSIT) },
          owner,
          [["deposit_of", { who: owner.publicKey() }]],
        );
        if ("refused" in outcome) return outcome.refused.name;
        await Promise.all([scene.money(2, "counter"), this.refresh()]);
        scene.henPaid();
        scene.say("customer", "Open at 3 a.m. Lovely.");
        done.paid = true;
        check();
        return "Paid in full, in the middle of an attack.";
      }),
      more,
    ];
  }

  betrayal() {
    const { scene } = this.stage;
    scene.guardian("rogue");
    scene.look("office");
    scene.clock(215);
    scene.say("guardian", "Who needs customers?");
    const live = () => this.bank.liveCode();
    /** @type {Set<string>} */
    const tried = new Set();
    const more = h("div");
    /** @param {string} name @param {string} label @param {() => Promise<Outcome>} act @param {string} explain */
    const crime = (name, label, act, explain) =>
      this.move(label, async () => {
        scene.say(null);
        scene.look("office");
        const outcome = await act();
        tried.add(name);
        if (tried.size === 5) finish();
        if (!("refused" in outcome)) return "It went through.";
        scene.crankJams(outcome.refused.name);
        return [h("b", {}, outcome.refused.name), ` ${explain}`];
      });
    const finish = () =>
      fill(
        more,
        h(
          "p",
          {},
          "So the worst a stolen guardian key can do is close more doors. That is a nuisance, and the signers can undo it and fire the guardian. Nobody loses a deposit.",
        ),
        this.onward("Check what changed"),
      );
    const raise = this.move("Raise the cap to 9,000 XLM", async () => {
      scene.say(null);
      const turning = scene.crank(1);
      const outcome = await this.patch(
        "Cap borrow + borrow_to at 9,000 XLM",
        await live(),
        LENDING_DOORS,
        cap(units(9_000)),
      );
      await turning;
      if ("refused" in outcome) return outcome.refused.name;
      this.guards += 1;
      await this.refresh();
      const again = await this.borrow("borrow", 1, LOOT);
      tried.add("raise");
      if (tried.size === 5) finish();
      if (!("refused" in again)) return "Accepted, and the thief got through.";
      return [
        "Accepted, but it only adds a second guard, and the first one stays. The thief tried again at once: ",
        h("b", {}, again.refused.name),
        ".",
      ];
    });
    return [
      h(
        "p",
        {},
        "Forget the thief. The guardian’s key is now in the wrong hands, and you hold it. Do your worst.",
      ),
      crime(
        "close",
        "Close withdrawals",
        async () => this.patch("Close withdraw", await live(), [WITHDRAW_DOOR], CLOSE),
        "The bank put withdraw out of reach when it opened.",
      ),
      crime(
        "evil",
        "Slip in code of my own",
        async () => {
          const evil = await live();
          evil[evil.length - 1] ^= 1;
          return this.patch("Patch code changed by one bit", evil, LENDING_DOORS, CLOSE);
        },
        "One bit was different. Cliquet only starts from the exact code the vaults run.",
      ),
      crime(
        "old",
        "Put the old code back",
        async () =>
          this.patch(
            "Patch the code from before",
            this.before ?? (await live()),
            LENDING_DOORS,
            CLOSE,
          ),
        "The old code is genuine, but it is not what the vaults run now. No way back.",
      ),
      crime(
        "lift",
        "Take the patch off",
        async () => {
          const { cliquet, tag, people } = this.bank;
          const args = {
            tag,
            signer: people.guardian.publicKey(),
            action: { tag: "Lift", values: [0] },
          };
          return this.attempt(
            "Guardian",
            "Lift the patch",
            cliquet,
            "propose",
            args,
            people.guardian,
            this.#fleetViews(),
          );
        },
        "Only the signers can loosen anything, together, and after a delay.",
      ),
      raise,
      more,
    ];
  }

  comparison() {
    const { scene, sheet } = this.stage;
    scene.say(null);
    scene.guardian("awake");
    const more = h("div");
    return [
      h(
        "p",
        {},
        "You do not have to believe the drawing. This downloads the code of vault 1 from the network and compares it with the code you downloaded before the first patch.",
      ),
      this.move(
        "Compare the bytes",
        async () => {
          const before = /** @type {Uint8Array} */ (this.before);
          const after = await this.bank.liveCode();
          const vault = this.bank.vaults[0].id;
          fill(
            sheet,
            h("h3", {}, "Vault 1, before and after"),
            h(
              "p",
              {},
              `${count(before.length)} bytes became ${count(after.length)}. Each block is one function, as wide as its code. Grey blocks did not change.`,
            ),
            xray(before, after),
            h(
              "p",
              { className: "small" },
              "Check it with your own tools: ",
              download(before, `vault-before.wasm`),
              " ",
              download(after, `vault-after.wasm`),
              ` Contract ${short(vault)}, code hash `,
              h("code", {}, short(hex(sha256(after)), 8, 6)),
            ),
          );
          sheet.hidden = false;
          sheet.scrollIntoView({ block: "nearest" });
          fill(more, this.onward("Wake the signers"));
          return "A guard can stop a call or pass it on untouched. It has no other instruction.";
        },
        { main: true },
      ),
      more,
    ];
  }

  morning() {
    const { scene, wasm, delay } = this.stage;
    const { cliquet, tag, people, vaults } = this.bank;
    const { owner, partner } = people;
    scene.look("signers");
    scene.clock(300);
    scene.signers(true, false);
    scene.say("signers", "Is it morning already?");
    let id = -1;
    const steps = h("div");
    /** @param {string} who @param {string} what @param {string} fn @param {object} args @param {Keypair} key */
    const act = (who, what, fn, args, key) =>
      this.attempt(who, what, cliquet, fn, args, key, this.#fleetViews(id < 0 ? undefined : id));
    const install = () =>
      act(
        "Signer 1",
        "Install the repaired code",
        "execute",
        { tag, signer: owner.publicKey(), id, witness: vaults[0].id },
        owner,
      );
    const refusal = (/** @type {Outcome} */ outcome) =>
      "refused" in outcome
        ? [h("b", {}, outcome.refused.name), ` ${outcome.refused.meaning}`]
        : "It went through.";

    const propose = this.move("Signer 1: propose the repaired code", async () => {
      scene.say(null);
      const action = { tag: "Replace", values: [sha256(wasm.demo_vault_fixed)] };
      const outcome = await act(
        "Signer 1",
        "Propose the repaired code",
        "propose",
        { tag, signer: owner.publicKey(), action },
        owner,
      );
      if ("refused" in outcome) return refusal(outcome);
      id = outcome.value;
      steps.append(alone);
      return "Proposed. It checks deposits before lending.";
    });
    const alone = this.move("Signer 1: install it alone", async () => {
      const outcome = await install();
      steps.append(approve);
      return refusal(outcome);
    });
    const approve = this.move("Signer 2: approve", async () => {
      scene.signers(true, true);
      const outcome = await act(
        "Signer 2",
        "Approve the repair",
        "approve",
        { tag, signer: partner.publicKey(), id },
        partner,
      );
      if ("refused" in outcome) return refusal(outcome);
      const { ready_at } = await cliquet.read("proposal", { tag, id });
      steps.append(early, wait);
      this.#sunrise(Number(ready_at), wait, () => steps.append(late));
      return `Two signatures out of two. Now everyone gets ${delay} seconds to object. A real team would pick days.`;
    });
    const early = this.move("Install it right now", async () => refusal(await install()));
    const wait = h("p", { className: "countdown" });
    const late = this.move(
      "Install the repaired code",
      async () => {
        const outcome = await install();
        if ("refused" in outcome) return refusal(outcome);
        scene.look("bank");
        scene.shutters(Object.keys(NAMES), 0);
        await this.refresh();
        steps.append(last);
        return "All three vaults run the repaired code. The guards are gone, no longer needed.";
      },
      { main: true },
    );
    const last = this.move("Send the thief one more time", async () => {
      const outcome = await this.borrow("borrow", 1, LOOT);
      steps.append(this.onward("Close the case"));
      return "refused" in outcome
        ? [
            h("b", {}, outcome.refused.name),
            " This time it is the vault itself that says no. The hole is closed.",
          ]
        : "The thief got through.";
    });
    steps.append(propose);
    return [
      h(
        "p",
        {},
        "The patch bought time. Now the real fix, the slow way: it takes both signers and a delay, because this key ring can change everything.",
      ),
      steps,
    ];
  }

  /**
   * The delay, as a sunrise.
   * @param {number} readyAt in seconds @param {HTMLElement} words @param {() => void} done
   */
  async #sunrise(readyAt, words, done) {
    const { scene, delay } = this.stage;
    for (;;) {
      const left = readyAt - Date.now() / 1000;
      if (this.over) return;
      const t = Math.min(1, Math.max(0, 1 - left / delay));
      scene.dawn(t);
      scene.clock(300 + 240 * t);
      if (left <= 0) break;
      words.textContent = `The sun is rising. ${Math.ceil(left)} seconds left.`;
      await sleep(250);
    }
    // The network's clock is the time of its last ledger, a little behind.
    words.textContent = "Waiting for the next ledger…";
    if (this.stage.network.settings.name === "testnet") await sleep(6000);
    words.textContent = "";
    if (!this.over) done();
  }

  recap() {
    const { scene, receipts, network } = this.stage;
    scene.look("bank");
    scene.guardian("asleep");
    scene.signers(true, true);
    scene.clock(540);
    scene.say("customer", "Did I miss anything?");
    const link = network.link("contract", this.bank.vaults[0].id);
    const lead = h("p", { className: "lead" });
    const tell = () =>
      fill(
        lead,
        `You sent ${receipts.sent} transactions, and ${receipts.refused} of them were refused.`,
      );
    tell();
    Promise.all(this.lines.values()).then(tell);
    return [
      lead,
      h(
        "p",
        {},
        "The refusals are on the ledger too, with their reason. ",
        link &&
          h("a", { href: link, target: "_blank", rel: "noopener" }, "See vault 1 on the explorer"),
        link && ".",
      ),
      h("p", {}, "Below, the same engine reads real contracts. Yours too, if you have one."),
      h("a", { className: "button main", href: "#try" }, "Try your contract"),
    ];
  }
}

/** @param {Uint8Array} bytes @param {string} name */
export function download(bytes, name) {
  const file = new Blob([/** @type {BlobPart} */ (bytes)], { type: "application/wasm" });
  return h("a", { href: URL.createObjectURL(file), download: name }, name);
}
