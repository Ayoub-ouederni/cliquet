// @ts-check
/**
 * What an assistant can do with Cliquet. Everything here only reads, but for
 * the practice night, which lives in this process, and `place_guard`, which
 * is not there at all unless someone turned the guardian mode on.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { COMMANDS, describe, key as keyFromEnvironment, ruleFrom } from "../bin/commands.js";
import { Cliquet, hex, sha256 } from "../client/cliquet.js";
import { past } from "../client/history.js";
import { Inquiry, ledgerOf } from "../client/inquiry.js";
import { functions, leftOpen } from "../client/inspect.js";
import { Network, TESTNET } from "../client/network.js";
import { artifact, deployment, loadEngine } from "../client/node.js";
import { PRACTICE_PASSPHRASE } from "../client/practice.js";
import { august } from "./night.js";
import { called, clock, groups, Names, quoted, some } from "./words.js";

/** @typedef {import("../client/history.js").Past} Past */
/** @typedef {import("../client/inquiry.js").Replay} Replay */
/**
 * @typedef {object} Place a network, and all we need to look at it
 * @property {string} called
 * @property {Network} network
 * @property {Cliquet} cliquet
 * @property {any} deployed
 * @property {Inquiry} inquiry
 * @property {() => Keypair} key the guardian's
 */
/**
 * @typedef {object} Tool
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {any} inputSchema
 * @property {any} annotations
 * @property {(given: any) => Promise<string>} run
 */

const CONTRACT = "^C[A-Z2-7]{55}$";
const ACCOUNT = "^G[A-Z2-7]{55}$";
const HASH = "^[0-9a-f]{64}$";
const FLEET = "^[CG][A-Z2-7]{55}/[a-z0-9-]{1,32}$";

const contract = {
  type: "string",
  pattern: CONTRACT,
  description: "Address of the contract, C...",
};
const fleet = {
  type: "string",
  pattern: FLEET,
  description: "The fleet, as G.../name. recent_calls says which one a contract is in.",
};
const minutes = {
  type: "integer",
  minimum: 1,
  maximum: 360,
  description: "How far back to look. 60 if you do not say.",
};
/** The networks where money is worth nothing. We sign on no other. */
const TO_PLAY_WITH = [TESTNET.passphrase, PRACTICE_PASSPHRASE];

/** Less than this, in the smallest unit, is not a loss. */
const DUST = 100n;
/** How many transactions, and accounts, one answer goes through. */
const SHOWN = 60;

/** What we cannot see, and nobody would guess. */
const BLIND =
  "Not here: calls that failed, and those that left no event if their sender did nothing else to this contract.";

/** What a rule is made of. @type {Record<string, any>} */
const RULE = {
  rule: {
    type: "string",
    enum: ["close", "cap", "distinct", "without"],
    description:
      "close: refuse every call. cap: refuse what goes over a total. distinct: refuse when two arguments are the same. without: refuse a list that holds one kind of request.",
  },
  functions: {
    type: "array",
    items: { type: "string", pattern: "^\\w{1,32}(:\\w{1,32}){0,2}$" },
    minItems: 1,
    maxItems: 8,
    description:
      "The functions to guard. To say which argument the rule looks at: borrow:amount for cap, swap:token_in:token_out for distinct, submit:requests for without. Arguments also go by position, from 0.",
  },
  total: {
    type: "string",
    pattern: "^\\d{1,17}$",
    description: "For cap: the total, in the smallest unit of the token.",
  },
  per: {
    type: "string",
    pattern: "^\\d{1,8}[dhmsl]$",
    description: "For cap, if it should empty with time: 1d, 12h, 30m, 90s, or 720l for ledgers.",
  },
  item: {
    type: "string",
    pattern: "^\\w{1,32}=\\d{1,10}$",
    description: "For without: a field and its number, such as request_type=4.",
  },
};
const READS = { readOnlyHint: true, openWorldHint: true };

/** The options of the command line for a rule. @param {any} given */
function optionsOf({ rule, total, per, item }) {
  const wants = { cap: total, without: item }[/** @type {"cap" | "without"} */ (rule)];
  if (rule === "cap" && !wants) throw new Error("A cap needs a total.");
  if (rule === "without" && !wants) throw new Error("Say which item to refuse.");
  if ((total && rule !== "cap") || (per && rule !== "cap") || (item && rule !== "without"))
    throw new Error("total and per go with cap, and item goes with without.");
  return {
    cap: rule === "cap" ? total : undefined,
    per,
    distinct: rule === "distinct" ? true : undefined,
    without: rule === "without" ? item : undefined,
  };
}

/** The same rule, as words for the command line. @param {string} tag @param {any} given */
function commandFor(tag, { rule, functions: names, total, per, item }) {
  /** @type {Record<string, string[]>} */
  const more = { cap: [total], without: [item] };
  const what = [...(more[rule] ?? []), ...names, ...(per ? ["--per", per] : [])];
  return ["node bin/cliquet.js", rule, tag, ...what].join(" ");
}

export class Toolbox {
  /** @type {Place | null} */
  #practice = null;
  /** @type {Promise<Place> | null} */
  #testnet = null;
  /** @type {Promise<{ engine: import("../client/engine.js").Engine, module: WebAssembly.Module }> | null} */
  #engines = null;

  /**
   * @param {object} [options]
   * @param {boolean} [options.guardian] whether guards can be placed
   * @param {Network} [options.network] the public test network if you do not say
   * @param {any} [options.deployed] what is on it
   * @param {() => Keypair} [options.key] the guardian's, from the environment if you do not say
   */
  constructor({ guardian = false, network, deployed, key = keyFromEnvironment } = {}) {
    this.guardian = guardian;
    this.network = network ?? new Network(TESTNET);
    this.deployed = deployed ?? deployment("testnet");
    this.key = key;
    this.tools = this.#list();
  }

  /** @param {string} name */
  find(name) {
    return this.tools.find((tool) => tool.name === name);
  }

  #load() {
    this.#engines ??= (async () => {
      const [engine, module] = await Promise.all([
        loadEngine(),
        WebAssembly.compile(/** @type {BufferSource} */ (artifact("local_network"))),
      ]);
      return { engine, module };
    })();
    return this.#engines;
  }

  /** @param {string} called @param {Network} network @param {any} deployed @param {() => Keypair} key @returns {Promise<Place>} */
  async #place(called, network, deployed, key) {
    const { engine, module } = await this.#load();
    const cliquet = new Cliquet(network, deployed.cliquet.contract, artifact("cliquet"));
    const inquiry = new Inquiry(network, cliquet, engine, module);
    return { called, network, cliquet, deployed, inquiry, key };
  }

  #public() {
    const { network, deployed, key } = this;
    this.#testnet ??= this.#place("the test network", network, deployed, key);
    return this.#testnet;
  }

  /**
   * Where something is: on the practice network if a night was played and it is
   * there, and on the test network otherwise. Addresses are never on both.
   * @param {(place: Place) => Promise<any>} look throws or gives nothing if it is not there
   */
  async #where(look) {
    const here = this.#practice;
    if (here && (await look(here).catch(() => null))) return here;
    return this.#public();
  }

  /** @param {string} id */
  #ofContract(id) {
    return this.#where(({ network }) => network.codeOf(id));
  }

  /** @param {string} tag */
  #ofFleet(tag) {
    return this.#where(({ cliquet }) => cliquet.read("fleet", { tag }));
  }

  /**
   * Runs a command of the command line, and gives back what it says.
   * @param {Place} place @param {string} name @param {string[]} args @param {Record<string, any>} [options]
   */
  async #command({ network, deployed, cliquet, key }, name, args, options = {}) {
    const { engine } = await this.#load();
    /** @type {string[]} */
    const said = [];
    const say = (/** @type {string} */ words) => void said.push(words);
    const context = { args, options, network, deployed, engine, cliquet, say, key };
    const result = await COMMANDS[name](context);
    return { said, result };
  }

  /**
   * The names of the tokens and of the contract, for one answer.
   * @param {Place} place @param {string} id @param {Past[]} all @param {string[]} used the
   *   tokens the contract works with
   */
  async #names({ inquiry }, id, all, used) {
    const moved = all.flatMap(({ moves }) => moves.map(({ token }) => token));
    const tokens = [...new Set([...used, ...moved])].filter((token) => token !== id);
    return new Names(id, await Promise.all(tokens.map((token) => inquiry.token(token))), used);
  }

  /** @returns {Tool[]} */
  #list() {
    const tools = [
      this.#recentCalls(),
      this.#explainTransaction(),
      this.#compareRules(),
      this.#inspectContract(),
      this.#previewPatch(),
      this.#fleetStatus(),
      this.#verifyFleet(),
      this.#compareCode(),
      this.#practiceNight(),
    ];
    if (this.guardian) tools.push(this.#placeGuard());
    return tools;
  }

  /** @returns {Tool} */
  #recentCalls() {
    return {
      name: "recent_calls",
      title: "What happened to a contract lately",
      description:
        "Start here when a contract is losing money. Lists the transactions that called it or moved its money, oldest first, with their arguments, what each account put in and took out, and what the contract held before and after. Only calls that went through.",
      inputSchema: schema({ contract, minutes }, ["contract"]),
      annotations: READS,
      run: async ({ contract: id, minutes: span = 60 }) => {
        const place = await this.#ofContract(id);
        const { inquiry, called } = place;
        const [{ all, notes }, tag] = await Promise.all([
          inquiry.recent(id, span),
          inquiry.fleetOf(id),
        ]);
        const lines = [
          `${id} on ${called}, ${tag ? `in the fleet ${tag}` : "in no fleet of Cliquet"}.`,
          `Last ${some(span, "minute")}: ${some(all.length, "transaction")}. Times are in UTC.`,
          ...notes,
          BLIND,
        ];
        if (all.length === 0) return lines.join("\n");
        const { code, before, after, tokens } = await inquiry.overview(id, all);
        const names = await this.#names(place, id, all, tokens);
        const list = functions(code);
        lines.push("", "The contract, before the first of them and now:");
        lines.push(...names.states(before, after), "");
        // An answer has to stay readable, however many calls someone makes.
        const early = Math.max(0, all.length - SHOWN);
        if (early > 0)
          lines.push(
            `The first ${early} are left out here, and counted below. Ask for fewer minutes, or explain one of them.`,
          );
        for (const [i, tx] of all.entries()) {
          if (i < early) continue;
          const [call] = tx.calls;
          const what = call ? names.call(call, list) : "something other than a call";
          lines.push(`${i + 1}. ${clock(tx.time)} ${names.of(tx.by)}: ${what}`);
          const inside = tx.calls.slice(1).filter((inner) => inner.contract === id);
          for (const inner of inside) lines.push(`     which called ${names.call(inner, list)}`);
          const moved = names.moves(tx.moves);
          if (moved) lines.push(`     ${moved}`);
          if (tx.memo) lines.push(`     memo, written by the sender: ${quoted(tx.memo)}`);
          lines.push(`     ${tx.hash}`);
        }
        lines.push(
          "",
          "By account, those who only gained first:",
          ...accounts(id, all, names),
          "",
          ...names.legend(),
        );
        return lines.join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #explainTransaction() {
    return {
      name: "explain_transaction",
      title: "What one transaction did",
      description:
        "Everything about one transaction: who sent it, each call inside it with its arguments, the money that moved, and what the contract held, what its own books said and what one share was worth just before and just after. Also lists the rules that fit the functions it called.",
      inputSchema: schema(
        {
          transaction: { type: "string", pattern: HASH, description: "Its hash." },
          contract: {
            ...contract,
            description: "The contract it did something to, if it is not the one it called.",
          },
        },
        ["transaction"],
      ),
      annotations: READS,
      run: async ({ transaction, contract: given }) => {
        const place = await this.#where(({ network }) => past(network, transaction));
        const { network, inquiry, called } = place;
        const tx = await past(network, transaction);
        if (!tx)
          throw new Error(
            `No such transaction went through on ${called}. It may have been refused, or be older than the week nodes remember.`,
          );
        const id = given ?? tx.calls[0]?.contract;
        if (!id) throw new Error("This transaction calls no contract.");
        const { all } = await history(inquiry, id, tx);
        const seen = await inquiry.explain(id, tx, all);
        const { code, fleet: tag, before, after, faithful, tokens } = seen;
        const names = await this.#names(place, id, [tx], tokens);
        const deep = tx.calls.map(
          (call) => `${"  ".repeat(call.depth + 1)}${names.call(call, functions(code))}`,
        );
        const doors = new Set(tx.calls.filter((c) => c.contract === id).map((c) => c.function));
        const { said } = await this.#command(place, "inspect", [hex(sha256(code))]);
        const fits = said.filter((line) => doors.has(/^\s+(\w+)\(/.exec(line)?.[1] ?? ""));
        return [
          `Transaction ${tx.hash} on ${called}, ledger ${tx.ledger}, ${new Date(tx.time * 1000).toISOString()}`,
          `Sent by ${tx.by}. It went through.`,
          ...(tx.memo ? [`Memo, written by the sender: ${quoted(tx.memo)}`] : []),
          "",
          "Its calls, those inside others further to the right:",
          ...deep,
          "",
          `Money in and out of the contract: ${names.moves(tx.moves) || "none"}`,
          "",
          "The contract, just before and just after:",
          ...names.states(before, after),
          ...(faithful
            ? []
            : [
                "  (played again on a copy, it did not move the same money: take these two with care)",
              ]),
          "",
          `Rules that fit what it called${tag ? `, in the fleet ${tag}` : ""}:`,
          ...(fits.length > 0 ? fits : ["  none"]),
          "",
          ...names.legend(),
        ].join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #compareRules() {
    return {
      name: "compare_rules",
      title: "What each rule would have stopped",
      description:
        "Tries one to three rules on a private copy of the contract. Goes back to before the first recent call, puts the rule in place, the real patch, and plays every call again in order: those of the suspects and those of everyone else. Says for each rule which calls it refuses, to whom, what one share is worth at the end, and what stays open. Sends nothing.",
      inputSchema: schema(
        {
          contract,
          suspects: {
            type: "array",
            items: { type: "string", pattern: `${ACCOUNT}|${HASH}` },
            minItems: 1,
            maxItems: 50,
            description: "Accounts of the attackers, or hashes of single transactions.",
          },
          rules: {
            type: "array",
            items: schema(RULE, ["rule", "functions"]),
            minItems: 1,
            maxItems: 3,
          },
          also_try: {
            type: "array",
            maxItems: 5,
            items: schema(
              {
                function: { type: "string", pattern: "^\\w{1,32}$" },
                args: {
                  type: "object",
                  description: "All of them, by name. Large numbers as text.",
                },
                by: { type: "string", pattern: ACCOUNT, description: "Who would sign it." },
              },
              ["function", "args", "by"],
            ),
            description: "Calls to try at the end of each one, such as a customer who withdraws.",
          },
          minutes,
        },
        ["contract", "suspects", "rules"],
      ),
      annotations: READS,
      run: async ({ contract: id, suspects, rules, also_try: more = [], minutes: span = 60 }) => {
        const place = await this.#ofContract(id);
        const { inquiry, cliquet, network } = place;
        const { all, notes } = await inquiry.recent(id, span);
        const suspected = (/** @type {Past} */ tx) =>
          suspects.includes(tx.by) || suspects.includes(tx.hash);
        if (!all.some(suspected))
          throw new Error(`None of these suspects called it in the last ${some(span, "minute")}.`);
        const list = functions(await network.codeOf(id));
        const patches = rules.map((/** @type {any} */ rule) =>
          ruleFrom(optionsOf(rule), list, rule.functions),
        );
        const trial = await inquiry.compare(id, all, patches, more);
        const { without, worlds, faithful, fleet: tag, past: played, tokens } = trial;
        const names = await this.#names(place, id, played, tokens);
        const guarded = tag ? (await cliquet.read("fleet", { tag })).config.protected : [];
        const tell = (/** @type {typeof without} */ world) =>
          outcome(world, id, suspected, names, more);
        const lines = [
          `Played again on a private copy: ${some(played.length, "transaction")}, in order, from before the first one. Nothing was sent.`,
          faithful
            ? "Without any rule, the copy moves the same money as the ledger did, so it can be trusted for this."
            : "CAREFUL: without any rule, the copy does not move the same money as the ledger did. Something it depends on is missing, so take what follows as a hint.",
          ...notes,
          BLIND,
          "",
          "WITHOUT A RULE",
          ...tell(without),
        ];
        for (const [i, { doors, rule, ...world }] of worlds.entries()) {
          const closed = doors.map((door) => door.function);
          const open = guarded.filter((/** @type {string} */ name) => !closed.includes(name));
          const others = leftOpen(list, doors, rule).filter((name) => !guarded.includes(name));
          lines.push(
            "",
            `RULE ${i + 1}: ${byName(describe(rule, doors), doors, list)}`,
            ...tell(world),
            `  ${world.code.length - without.code.length} bytes more. The ${list.length - doors.length} other functions keep every byte they had${open.length > 0 ? `, and no guardian can ever touch ${open.join(", ")}` : ""}.`,
            ...(others.length > 0
              ? [
                  `  CHECK: still open, and much alike: ${others.join(", ")}. Those that move money need the rule too.`,
                ]
              : []),
          );
        }
        const legend = names.legend();
        return [...lines, "", ...legend].join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #inspectContract() {
    return {
      name: "inspect_contract",
      title: "Which rules fit a contract",
      description:
        "Lists the functions of a contract and the rules each one can take, and says whether the contract could join a fleet as it is.",
      inputSchema: schema({ contract }, ["contract"]),
      annotations: READS,
      run: async ({ contract: id }) => {
        const place = await this.#ofContract(id);
        const { said } = await this.#command(place, "inspect", [id]);
        const tag = await place.inquiry.fleetOf(id);
        return [
          `${id} on ${place.called}, ${tag ? `in the fleet ${tag}` : "in no fleet of Cliquet"}.`,
          ...said,
        ].join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #previewPatch() {
    return {
      name: "preview_patch",
      title: "The next patch of a fleet, without sending it",
      description:
        "Builds the next patch of a fleet and gives the hash of the code it would run, the check that nothing else changes, and the command a human can use to send it. Sends nothing.",
      inputSchema: schema(
        {
          fleet,
          ...RULE,
          listing: { type: "boolean", description: "Also show every instruction of the guards." },
        },
        ["fleet", "rule", "functions"],
      ),
      annotations: READS,
      run: async ({ fleet: tag, listing = false, ...given }) => {
        const place = await this.#ofFleet(tag);
        const options = optionsOf(given);
        const { said, result } = await this.#command(
          place,
          "preview",
          [tag, ...given.functions],
          options,
        );
        const after = hex(result.after);
        const at = said.findIndex((line) => line.startsWith("\n"));
        const { config } = await place.cliquet.read("fleet", { tag });
        const touched = given.functions
          .map((/** @type {string} */ text) => text.split(":")[0])
          .filter((/** @type {string} */ name) => config.protected.includes(name));
        return [
          ...(listing || at < 0 ? said : said.slice(0, at)),
          "",
          ...(touched.length > 0
            ? [
                `The contract will refuse this one: ${touched.join(", ")} is out of reach of the guardians.`,
              ]
            : []),
          this.guardian
            ? `To place it: place_guard with code_after ${after}`
            : "This connector cannot place it: the guardian mode is off. Whoever starts the connector can turn it on, with CLIQUET_GUARDIAN=on.",
          place === this.#practice
            ? "On a live fleet, a human who has the guardian's key in CLIQUET_SECRET could also send it with:"
            : "A human who has the guardian's key in CLIQUET_SECRET can send it with:",
          `  ${commandFor(tag, given)} --expect ${after}`,
        ].join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #fleetStatus() {
    return {
      name: "fleet_status",
      title: "Who can do what in a fleet",
      description:
        "The guardians, the signers, the functions no guardian can touch, and the guards in force.",
      inputSchema: schema({ fleet }, ["fleet"]),
      annotations: READS,
      run: async ({ fleet: tag }) => {
        const place = await this.#ofFleet(tag);
        return (await this.#command(place, "status", [tag])).said.join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #verifyFleet() {
    return {
      name: "verify_fleet",
      title: "Rebuild the live code of a fleet",
      description:
        "Rebuilds the code a fleet runs from the public list of its guards, and checks that nothing else was added.",
      inputSchema: schema({ fleet }, ["fleet"]),
      annotations: READS,
      run: async ({ fleet: tag }) => {
        const place = await this.#ofFleet(tag);
        return (await this.#command(place, "verify", [tag])).said.join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #compareCode() {
    const side = {
      type: "string",
      pattern: `${CONTRACT}|${HASH}`,
      description: "Address of a contract, or the hash of its code.",
    };
    return {
      name: "compare_code",
      title: "What differs between two versions of a contract",
      description:
        "Compares two versions byte by byte, and says which guards were added and whether anything else changed.",
      inputSchema: schema({ before: side, after: side }, ["before", "after"]),
      annotations: READS,
      run: async ({ before, after }) => {
        const place = await this.#where(({ network }) =>
          after.startsWith("C") ? network.codeOf(after) : network.wasmOf(after),
        );
        return (await this.#command(place, "compare", [before, after])).said.join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #practiceNight() {
    return {
      name: "start_practice_night",
      title: "A robbed pool to practise on",
      description:
        "Opens a practice network in this process and plays a night on it, with the code of a real pool that was robbed in August 2026 and invented money. Gives the address of the pool. Use the other tools on it as on a real one. Nothing leaves this computer. The first time, it downloads the code of the pool, 29 KB.",
      inputSchema: schema(
        {
          bot_on_guard: {
            type: "boolean",
            description:
              "Whether a bot was watching. It closes all trading a few seconds after the first theft. false if you do not say.",
          },
        },
        [],
      ),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      run: async ({ bot_on_guard: bot = false }) => {
        const night = await august({ bot });
        const { network, deployed, pool, tag, guardian } = night;
        this.#practice = await this.#place(
          "the practice network",
          network,
          deployed,
          () => guardian,
        );
        return [
          `The practice network is open. The pool is ${pool.id}, in the fleet ${tag}.`,
          "It has shareholders, who trust it with BLND and dollars, and people who trade. All the money is invented.",
          bot
            ? "It was robbed less than an hour ago. A bot closed all trading, and nobody has looked further."
            : "It lost money in the last hour, and nobody has looked into it yet.",
          `Withdrawals go through exit_pool. An account with shares: ${night.saver.publicKey()}`,
          "It stays open as long as this connector runs, or until the next practice night.",
        ].join("\n");
      },
    };
  }

  /** @returns {Tool} */
  #placeGuard() {
    return {
      name: "place_guard",
      title: "Place a guard on a whole fleet",
      description:
        "Sends the patch, signed with the guardian's key of this computer. Every contract of the fleet starts refusing what the rule says, for everyone, at once. It cannot be undone from here: only the signers can lift a guard, after their delay. Get a yes from the human on duty for this exact rule first.",
      inputSchema: schema(
        {
          fleet,
          ...RULE,
          code_after: {
            type: "string",
            pattern: HASH,
            description:
              "The hash preview_patch gave for this same rule. Nothing is sent if it differs.",
          },
        },
        ["fleet", "rule", "functions", "code_after"],
      ),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
      run: async ({ fleet: tag, code_after: expect, ...given }) => {
        const place = await this.#ofFleet(tag);
        if (!TO_PLAY_WITH.includes(place.network.settings.passphrase))
          throw new Error("Guards are only placed on the test network, or on the practice one.");
        // The contract decides what a guardian may do, not this program.
        const { rule, functions: names, total, item } = given;
        const args = { cap: [total], without: [item] }[/** @type {"cap"} */ (rule)] ?? [];
        optionsOf(given);
        const { said, result } = await this.#command(place, rule, [tag, ...args, ...names], {
          per: given.per,
          expect,
        });
        return [
          ...said,
          "",
          place === this.#practice
            ? "Only the signers can lift it. Nobody plays them on the practice network."
            : `Only the signers can lift it: node bin/cliquet.js propose ${tag} lift ${result.guard}`,
        ].join("\n");
      },
    };
  }
}

/**
 * Says "token_in" and not "argument 0", if the doors agree on it.
 * @param {string} words @param {import("../client/cliquet.js").Door[]} doors
 * @param {import("../client/inspect.js").Fn[]} list
 */
function byName(words, doors, list) {
  return words.replace(/argument (\d+)/g, (said, i) => {
    const called = doors.map(({ function: name }) => {
      return list.find((fn) => fn.name === name)?.inputs[Number(i)]?.name;
    });
    return called[0] && called.every((name) => name === called[0]) ? called[0] : said;
  });
}

/** What happened to a contract since a transaction, that one included. @param {Inquiry} inquiry @param {string} id @param {Past} tx */
async function history(inquiry, id, tx) {
  const { latestLedger } = await inquiry.network.server.getHealth();
  const { all, complete } = await inquiry.since(id, tx.ledger);
  const at = all.findIndex(({ hash }) => hash === tx.hash);
  if (!complete || latestLedger - tx.ledger > 17_280)
    throw new Error("Too much happened since then to go back to it.");
  return { all: at < 0 ? [tx, ...all] : all.slice(at) };
}

/** @param {string} id @param {Past[]} all @param {Names} names */
function accounts(id, all, names) {
  const calls = groups(all, (tx) => tx.by);
  // Whoever makes a token can say that anyone paid with it.
  const real = all.map(({ moves }) => ({
    moves: moves.filter(({ token }) => names.used.has(token)),
  }));
  const book = ledgerOf(id, real);
  // Those who only gained come first. Taking shares back does that too.
  const gained = (/** @type {string} */ who) => {
    const nets = [...(book.get(who)?.values() ?? [])].map(({ put, took }) => took - put);
    return nets.some((net) => net > 0n) && nets.every((net) => net > -DUST) ? 0 : 1;
  };
  const people = [...new Set([...calls.keys(), ...book.keys()])].sort(
    (a, b) => gained(a) - gained(b),
  );
  const rest = people.length - SHOWN;
  const lines = people.slice(0, SHOWN).flatMap((who) => {
    const sent = calls.get(who) ?? [];
    const did = groups(sent, (tx) => tx.calls[0]?.function ?? "other");
    const list = [...did].map(([name, txs]) => `${called(name)} x${txs.length}`);
    const money = [...(book.get(who) ?? [])].map(([token, { put, took }]) => {
      const net = took - put;
      return `     put in ${names.money(put, token)}, took out ${names.money(took, token)}: ${net > 0n ? "+" : ""}${names.money(net, token)}`;
    });
    return [`  ${names.of(who)}: ${list.join(", ") || "sent nothing itself"}`, ...money];
  });
  return rest > 0 ? [...lines, `  and ${some(rest, "other account")}`] : lines;
}

/**
 * How a period went for the suspects and for everyone else.
 * @param {any} world @param {string} id @param {(tx: Past) => boolean} suspected
 * @param {Names} names @param {any[]} more
 */
function outcome({ replays, before, after, tries }, id, suspected, names, more) {
  const reason = (/** @type {string | null} */ why) =>
    String(why).replace(/\bC[A-Z2-7]{55}\b/g, (address) => names.of(address));
  // Transactions that only sent the contract something are nobody's use of it.
  const calls = replays.filter((/** @type {Replay} */ { tx }) =>
    tx.calls.some((call) => call.contract === id),
  );
  const theirs = calls.filter((/** @type {Replay} */ { tx }) => suspected(tx));
  const others = calls.filter((/** @type {Replay} */ { tx }) => !suspected(tx));
  const tally = (/** @type {Replay[]} */ list) => {
    const count = (/** @type {string} */ result) => list.filter((r) => r.result === result).length;
    const parts = [
      `${count("passed")} went through`,
      count("refused") && `${count("refused")} refused by the rule`,
      count("failed") &&
        `${count("failed")} failed on their own, because balances are not what they were`,
    ];
    return `${some(list.length, "call")}, ${parts.filter(Boolean).join(", ")}`;
  };
  const name = (/** @type {Past} */ { calls: list }) => {
    return list.find(({ contract: to }) => to === id)?.function ?? "";
  };
  const refused = (/** @type {Replay[]} */ list) =>
    list
      .filter(({ result }) => result !== "passed")
      .map(({ tx, result, why }) => {
        const how = result === "refused" ? "refused" : "failed on its own";
        return `    ${clock(tx.time)} ${names.of(tx.by)} ${name(tx)}: ${how}, ${reason(why)}`;
      });
  const byFunction = groups(others, (/** @type {Replay} */ { tx }) => name(tx));
  const open = [...byFunction].map(([fn, list]) => {
    const passed = list.filter(({ result }) => result === "passed").length;
    return `${fn} ${passed} of ${list.length}`;
  });
  return [
    `  suspects: ${tally(theirs)}`,
    ...refused(theirs),
    `  everyone else: ${tally(others)}${open.length > 0 ? ` (${open.join(", ")})` : ""}`,
    ...refused(others),
    ...names.states(before, after),
    ...tries.map((/** @type {any} */ { result, why }, /** @type {number} */ i) => {
      const how =
        result === "passed"
          ? "goes through"
          : `${result === "refused" ? "refused by the rule" : "fails on its own"}, ${reason(why)}`;
      return `  then ${more[i].function} by ${names.of(more[i].by)}: ${how}`;
    }),
  ];
}

/** @param {Record<string, any>} properties @param {string[]} required */
function schema(properties, required) {
  return { type: "object", properties, required, additionalProperties: false };
}
