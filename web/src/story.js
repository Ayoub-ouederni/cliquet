// @ts-check
/**
 * The visit, chapter by chapter: thief, guardian, thief again, guardian gone
 * bad, then the morning. Every button is a real call to the network.
 */
import { Bank, inXlm, LENDING_DOORS, units, WITHDRAW_DOOR } from "../../client/bank.js";
import { hex, sha256 } from "../../client/cliquet.js";
import { cap, capPer, CLOSE, seconds } from "../../client/rules.js";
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

const SOURCE = "https://github.com/Stellar-Light/stellarlight/pull/2016";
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
  { who: "dog", title: "The evening before", run: "prevention" },
  { who: "hen", title: "9 a.m.", run: "recap" },
];

export class Story {
  /** Opened in the first chapter. @type {Bank} */
  bank;
  /** Vault 1 of that bank. The visit ends in another one. @type {string} */
  robbed;
  /** The code of the vaults before the first patch. @type {Uint8Array} */
  before;
  /** What the first patch did, in the visitor's bank. @type {{ doors: string[], closed: boolean }} */
  patched;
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
   * @param {{ main?: boolean, again?: () => string | null, served?: () => boolean }} [options]
   *   `again` gives the next label when the move can be played again, and `served` says
   *   when it must not be
   */
  move(label, action, { main = false, again, served } = {}) {
    const out = h("p", { className: "out", ariaLive: "polite" });
    const button = h("button", { className: main ? "main" : "", onclick: () => play() }, label);
    const play = async () => {
      if (this.busy || button.ariaDisabled === "true") return;
      this.#setBusy(true);
      button.classList.add("working");
      fill(out);
      try {
        const words = await action();
        fill(out, words);
        const following = again?.() ?? null;
        button.dataset.done = following ? "" : "yes";
        if (following) button.textContent = following;
        if (served?.()) retire(button);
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
        left: left === null ? null : Math.floor(inXlm(left)),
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
          this.robbed = bank.vaults[0].id;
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
              "an attacker took 717,519 USDC",
            ),
            " from a pool behind Blend, on Stellar. It took 36 transactions and 53 minutes. The only account that could stop it was locked. ",
            h("a", { href: "#august" }, "The file is below"),
            ".",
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
        this.patched = { doors: names, closed: chosenRule.tag === "Close" };
        scene.shutters(names, this.patched.closed ? 1 : 0.45);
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
    const { doors, closed } = this.patched;
    const lesson = closed
      ? "Closed means closed, whatever the amount."
      : "The cap is a running total. Asking for less, more often, does not get around it.";
    const elsewhere =
      doors.length > 1
        ? "Neither does the other door."
        : "But the other door is still open, and a guardian has to name every way out.";
    const done = { refused: false, paid: false };
    const more = h("div");
    const check = () => {
      if (done.refused && done.paid && !more.firstChild) {
        fill(
          more,
          h("p", {}, closed && doors.length > 1 ? lesson : `${lesson} ${elsewhere}`),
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
    /** @param {"borrow" | "borrow_to"} door @param {string} label @param {string} more */
    const help = (door, label, more) => {
      let last = /** @type {Outcome} */ ({ value: null });
      const ok = doors.includes(door)
        ? "That fits under the cap. The vault counted it."
        : "This door let you through. A guard watches a door, not the room behind it, so a guardian has to name every way out.";
      return this.move(
        label,
        async () => {
          scene.say(null);
          last = await this.borrow(door, 1, LOOT);
          return words(last, ok);
        },
        { again: () => ("refused" in last ? null : more) },
      );
    };
    return [
      h("p", {}, "Vault 2 is still full. Help yourself, as often as you like."),
      help("borrow", `Borrow ${LOOT} XLM from vault 2`, `Borrow ${LOOT} more`),
      help("borrow_to", `Send ${LOOT} XLM to a friend instead`, `Send ${LOOT} more`),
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
    const { doors, closed } = this.patched;
    const door = /** @type {"borrow" | "borrow_to"} */ (doors[0]);
    const higher = closed ? "Reopen, with a cap of 9,000 XLM" : "Raise the cap to 9,000 XLM";
    const raise = this.move(higher, async () => {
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
      const again = await this.borrow(door, 1, LOOT);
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
    const over = { approval: false, repair: false };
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

    const propose = this.move(
      "Signer 1: propose the repaired code",
      async () => {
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
      },
      { served: () => id >= 0 },
    );
    const alone = this.move(
      "Signer 1: install it alone",
      async () => {
        const outcome = await install();
        steps.append(approve);
        return refusal(outcome);
      },
      { served: () => true },
    );
    const approve = this.move(
      "Signer 2: approve",
      async () => {
        scene.signers(true, true);
        const outcome = await act(
          "Signer 2",
          "Approve the repair",
          "approve",
          { tag, signer: partner.publicKey(), id },
          partner,
        );
        if ("refused" in outcome) return refusal(outcome);
        over.approval = true;
        const { ready_at } = await cliquet.read("proposal", { tag, id });
        steps.append(early, wait);
        this.#sunrise(Number(ready_at), wait, () => {
          if (over.repair) return;
          retire(early.querySelector("button"));
          steps.append(late);
        });
        return `Two signatures out of two. Now everyone gets ${delay} seconds to object. A real team would pick days.`;
      },
      { served: () => over.approval },
    );
    // Clicked at the last moment, the first of these two buttons works as well.
    const repair = async () => {
      const outcome = await install();
      if ("refused" in outcome) return refusal(outcome);
      over.repair = true;
      for (const move of [early, late]) retire(move.querySelector("button"));
      scene.look("bank");
      scene.shutters(Object.keys(NAMES), 0);
      await this.refresh();
      steps.append(last);
      return "All three vaults run the repaired code. The guards are gone, no longer needed.";
    };
    const early = this.move("Install it right now", repair);
    const wait = h("p", { className: "countdown" });
    const late = this.move("Install the repaired code", repair, { main: true });
    const last = this.move(
      "Send the thief one more time",
      async () => {
        const outcome = await this.borrow("borrow", 1, LOOT);
        steps.append(this.onward("What about a faster thief?"));
        return "refused" in outcome
          ? [
              h("b", {}, outcome.refused.name),
              " This time it is the vault itself that says no. The hole is closed.",
            ]
          : "The thief got through.";
      },
      { served: () => true },
    );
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

  prevention() {
    const { scene, network, deployed, wasm, receipts, delay } = this.stage;
    const limit = 600;
    const steps = h("div");
    const once = { served: () => true };
    let ready = false;
    const open = this.move(
      `Open it, and allow ${limit} XLM an hour`,
      async () => {
        const slip = receipts.open("Bank", "Open another, with 2,500 XLM in each of 3 vaults");
        try {
          const { bank, receipt } = await Bank.create(network, deployed, wasm, {
            delay: BigInt(delay),
          });
          slip.accept(receipt);
          this.bank = bank;
        } catch (e) {
          slip.fail(/** @type {Error} */ (e).message);
          throw e;
        }
        scene.reset();
        scene.clock(1_200);
        scene.guardian("awake");
        await this.refresh();
        scene.look("office");
        const turning = scene.crank(2);
        const outcome = await this.patch(
          `Cap borrow + borrow_to at ${limit} XLM an hour`,
          await this.bank.liveCode(),
          LENDING_DOORS,
          capPer(units(limit), seconds(3_600)),
        );
        await turning;
        if ("refused" in outcome) return `Refused: ${outcome.refused.name}.`;
        scene.shutters(
          LENDING_DOORS.map((door) => door.function),
          0.45,
        );
        await this.refresh();
        scene.say("guardian", "Good night, everyone.");
        ready = true;
        steps.append(empty);
        return "8 p.m., and nothing is wrong. Each vault may lend 600 XLM, and its count goes down as time passes, all of it in an hour. The guardian can go to bed.";
      },
      { main: true, served: () => ready },
    );
    const empty = this.move(
      "At 3 a.m., take all 2,500 XLM in one transaction",
      async () => {
        scene.say(null);
        scene.guardian("asleep");
        scene.clock(180);
        const outcome = await this.borrow("borrow", 0, DEPOSIT);
        steps.append(settle);
        if (!("refused" in outcome)) return "The thief got through.";
        return [
          h("b", {}, outcome.refused.name),
          " Nobody woke up, and nobody had to. The money is still there.",
        ];
      },
      once,
    );
    const settle = this.move(
      "Settle for 400 XLM",
      async () => {
        const outcome = await this.borrow("borrow", 0, 400);
        steps.append(honest);
        scene.look("vaults");
        this.#watchRefill();
        if ("refused" in outcome) return outcome.refused.name;
        return `That is the price of a limit: up to ${limit} XLM at once, and twice that over an hour at the very worst. Watch the red plate of vault 1. It gains 10 XLM a minute.`;
      },
      once,
    );
    const honest = this.move(
      "As a customer, borrow 100 XLM from vault 3",
      async () => {
        const { owner } = this.bank.people;
        scene.look("counter");
        const outcome = await this.attempt(
          "Customer",
          "borrow 100 XLM, vault 3",
          this.bank.vaults[2],
          "borrow",
          { borrower: owner.publicKey(), amount: units(100) },
          owner,
          [["debt_of", { who: owner.publicKey() }]],
        );
        if ("refused" in outcome) return outcome.refused.name;
        await Promise.all([scene.money(2, "borrow"), this.refresh()]);
        scene.henPaid();
        scene.say("customer", "Same as every day.");
        steps.append(this.onward("Close the case"));
        return "Granted. The bank does business all year with this guard on.";
      },
      once,
    );
    steps.append(open);
    return [
      h(
        "p",
        {},
        "Every patch comes after the first theft. A thief who takes everything in a single transaction leaves nothing to patch. Only a limit set in advance stops that one.",
      ),
      h(
        "p",
        {},
        "So here is another bank with the same hole, the evening before. Nobody knows about the hole.",
      ),
      steps,
    ];
  }

  /** Keeps the plates up to date while a limit fills up again. */
  async #watchRefill() {
    const { bank, chapter } = this;
    const here = () => !this.over && this.bank === bank && this.chapter === chapter;
    for (;;) {
      await sleep(6_000);
      if (!here()) return;
      if (!this.busy) await this.refresh().catch(() => {});
    }
  }

  recap() {
    const { scene, receipts, network } = this.stage;
    scene.look("bank");
    scene.guardian("asleep");
    scene.signers(true, true);
    scene.dawn(1);
    scene.clock(540);
    scene.say("customer", "Did I miss anything?");
    const link = network.link("contract", this.robbed);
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

/** A move that has served its purpose. It keeps the focus. @param {Element | null} button */
function retire(button) {
  if (button) button.ariaDisabled = "true";
}

/** @param {Uint8Array} bytes @param {string} name */
export function download(bytes, name) {
  const file = new Blob([/** @type {BlobPart} */ (bytes)], { type: "application/wasm" });
  return h("a", { href: URL.createObjectURL(file), download: name }, name);
}
