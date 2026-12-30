// @ts-check
/** What each command of the tool does. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Address, Keypair, StrKey } from "@stellar/stellar-sdk";
import { hex, sha256 } from "../client/cliquet.js";
import { CannotPatch } from "../client/engine.js";
import {
  amountOf,
  door,
  functions,
  leftOpen,
  listOf,
  pairOf,
  pairs,
  REASONS,
  signature,
  upgradeOf,
} from "../client/inspect.js";
import { Refused } from "../client/network.js";
import {
  cap,
  capPer,
  CLOSE,
  distinct,
  inWords,
  ledgers,
  periodFrom,
  seconds,
  without,
} from "../client/rules.js";
import { money, shares } from "../client/signals.js";
import { verify } from "../client/verify.js";
import { compare } from "../client/wasm.js";
import { Watchman } from "../client/watch.js";

/**
 * @typedef {object} Context
 * @property {string[]} args
 * @property {Record<string, any>} options
 * @property {import("../client/network.js").Network} network
 * @property {any} deployed
 * @property {import("../client/engine.js").Engine} engine
 * @property {import("../client/cliquet.js").Cliquet} cliquet
 * @property {(words: string) => void} say for people, silent with --json
 * @property {() => Keypair} [key] signs, instead of CLIQUET_SECRET
 */

/** @param {number | bigint} n */
const count = (n) => n.toLocaleString("en-US");
/** @param {bigint} stroops */
const xlm = (stroops) => `${(Number(stroops) / 1e7).toFixed(4)} XLM`;
const clock = () => new Date().toLocaleTimeString("en-GB");

/** @param {string | undefined} value @param {string} what @returns {string} */
function need(value, what) {
  if (value === undefined) throw new Error(`Missing: ${what}. Run with --help to see how.`);
  return value;
}

/** The key that signs, which never appears in a command or in what we print. */
export function key() {
  const secret = process.env.CLIQUET_SECRET;
  if (!secret) throw new Error("Put the secret key of the account that signs in CLIQUET_SECRET.");
  if (!StrKey.isValidEd25519SecretSeed(secret))
    throw new Error("CLIQUET_SECRET is not a secret key.");
  return Keypair.fromSecret(secret);
}

/** @param {Context} context @param {string | undefined} source an address or a file */
async function codeFrom({ network }, source) {
  const from = need(source, "a contract, as an address, the hash of its code or a .wasm file");
  if (StrKey.isValidContract(from)) return network.codeOf(from);
  if (/^[0-9a-f]{64}$/.test(from)) return network.wasmOf(from);
  if (!existsSync(from)) throw new Error(`${from} is not a contract address, nor a file.`);
  return new Uint8Array(readFileSync(from));
}

/** The code a fleet runs now. @param {Context} context @param {string} tag */
async function codeOfFleet({ cliquet, network }, tag) {
  return network.wasmOf(hex(await cliquet.read("live_code", { tag })));
}

/** What the next patch of a fleet starts from. @param {Context} context @param {string} tag */
async function nextOfFleet(context, tag) {
  const [code, { next_guard: number }] = await Promise.all([
    codeOfFleet(context, tag),
    context.cliquet.read("fleet", { tag }),
  ]);
  return { code, number: Number(number) };
}

/** @param {import("../client/rules.js").Rule} rule @param {import("../client/cliquet.js").Door[]} doors */
export const describe = (rule, doors) =>
  `${doors.map((d) => d.function).join(" + ")} ${inWords(rule, doors[0].arg)}`;

/** @param {string} total */
function units(total) {
  if (!/^\d[\d_]*$/.test(total)) throw new Error(`${total} is not a whole number of units.`);
  return BigInt(total.replaceAll("_", ""));
}

/**
 * A rule and its doors, from the options and the names given.
 * @param {Record<string, any>} options @param {import("../client/inspect.js").Fn[]} all
 * @param {string[]} names
 */
export function ruleFrom(options, all, names) {
  const asked = ["cap", "distinct", "without"].filter((name) => options[name] !== undefined);
  if (asked.length > 1) throw new Error("Choose one rule: --cap, --distinct or --without.");
  if (options.per && options.cap === undefined) throw new Error("--per goes with --cap.");
  if (options.distinct) return pairs(all, names);
  let rule = CLOSE;
  if (options.cap !== undefined) {
    const total = units(options.cap);
    rule = options.per ? capPer(total, periodFrom(options.per)) : cap(total);
  }
  if (options.without !== undefined) {
    const [, field, value] = /^(\w+)=(\d+)$/.exec(options.without) ?? [];
    if (!field) throw new Error("--without takes a field and a number, as in request_type=4.");
    rule = without(field, Number(value));
  }
  return { rule, doors: names.map((name) => door(all, name, rule)) };
}

/**
 * What the bot looks at: the worth of a share if the tokens have weights, and
 * the money in the vaults otherwise.
 * @param {Record<string, any>} options @param {string} xlm
 */
function signalsFrom({ weight, supply, token, drop }, xlm) {
  if (!weight) return [money({ token: token ?? xlm, drop: Number(drop ?? 10) / 100 })];
  const weights = Object.fromEntries(
    weight.map((/** @type {string} */ text) => {
      const [, of, number] = /^(C[A-Z2-7]{55})=(\d+(?:\.\d+)?)$/.exec(text) ?? [];
      if (!of) throw new Error(`--weight takes a token and a number, as in C...=80, not ${text}.`);
      return [of, Number(number)];
    }),
  );
  return [shares({ weights, supply, drop: Number(drop ?? 0.5) / 100 })];
}

/** @param {Context} context @param {string} tag @param {string[]} names @param {Record<string, any>} rules */
async function patch(context, tag, names, rules) {
  const { cliquet, engine, options, say } = context;
  const guardian = (context.key ?? key)();
  const { code, number } = await nextOfFleet(context, tag);
  const { rule, doors } = ruleFrom(rules, functions(code), names);
  const predicted = hex(sha256(engine.patch(code, doors, rule, number)));
  if (options.expect && options.expect !== predicted)
    throw new Error(
      `Nothing was sent: this patch would give ${predicted}, not ${options.expect}. The fleet may have changed since the preview.`,
    );
  const receipt = await cliquet.emergency(guardian, tag, code, doors, rule, options.vault?.[0]);
  const installed = hex(receipt.value);
  if (installed !== predicted)
    throw new Error(`Installed ${installed}, but expected ${predicted}.`);
  say(`Guard ${number} is in force: ${describe(rule, doors)}.`);
  say(`The whole fleet runs ${installed}, as predicted.`);
  say(`Transaction ${receipt.hash}, ${xlm(receipt.fee)}`);
  return { guard: number, code: installed, transaction: receipt.hash, fee: receipt.fee };
}

/** @param {Context} context @param {"approve" | "execute" | "cancel"} what */
async function decide({ args, options, cliquet, say }, what) {
  const tag = need(args[0], "the fleet");
  const id = Number(need(args[1], "the number of the proposal"));
  const signer = key();
  const witness = what === "execute" ? { witness: options.vault?.[0] } : {};
  const call = { tag, signer: signer.publicKey(), id, ...witness };
  const receipt = await cliquet.send(what, call, signer);
  say(`Done: ${what} proposal ${id}. Transaction ${receipt.hash}`);
  if (what === "approve") {
    const { ready_at } = await cliquet.read("proposal", { tag, id });
    say(
      ready_at === undefined || ready_at === null
        ? "It still needs more approvals."
        : `It can be executed after ${new Date(Number(ready_at) * 1000).toISOString()}.`,
    );
  }
  return { transaction: receipt.hash };
}

/** Why something did not work, in words. @param {unknown} e @returns {string} */
export function explain(e) {
  if (e instanceof CannotPatch) return REASONS[e.message] ?? e.message;
  const { reason, message, detail } = /** @type {any} */ (e);
  if (reason) return `Refused: ${reason.name}. ${reason.meaning}`;
  if (e instanceof Refused)
    return `Refused: ${message}\n${detail === message ? "" : detail}`.trim();
  return message;
}

/** @type {Record<string, (context: Context) => Promise<any>>} */
export const COMMANDS = {
  async inspect(context) {
    const code = await codeFrom(context, context.args[0]);
    const all = functions(code);
    const way = upgradeOf(all);
    const { say, engine } = context;
    say(`${count(code.length)} bytes, sha256 ${hex(sha256(code))}`);
    say(
      way
        ? `It can join a fleet as it is, through ${signature(way)}.`
        : "It cannot join a fleet as it is: no function takes the hash of new code.",
    );
    const list = all.map((f) => {
      const can = (/** @type {import("../client/rules.js").Rule} */ rule, arg = 0) => {
        try {
          return engine.patch(code, [{ function: f.name, arg }], rule, 0).length > 0;
        } catch {
          return false;
        }
      };
      const [amount, pair, list] = [amountOf(f), pairOf(f), listOf(f)];
      const clocks = [seconds(1), ledgers(1)].filter(
        (period) => amount && can(capPer(1n, period), amount.i),
      );
      const field = list?.kinds.find((kind) => can(without(kind, 0), list.i));
      return {
        function: signature(f),
        close: can(CLOSE),
        cap: amount && can(cap(1n), amount.i) ? amount.name : null,
        per: clocks.map(({ tag }) => tag.toLowerCase()),
        distinct:
          pair && can(distinct(pair[1]), pair[0]) ? pair.map((i) => f.inputs[i].name) : null,
        without: field ?? null,
      };
    });
    for (const { function: name, close, cap: amount, per, distinct, without } of list) {
      const words = [
        close && "close",
        amount && `cap ${amount}`,
        per.length > 0 && `cap it per ${per.join(" or ")}`,
        distinct && `distinct ${distinct.join(", ")}`,
        without && `without ${without}`,
      ];
      say(`  ${name}: ${words.filter(Boolean).join(", ") || "cannot be guarded"}`);
    }
    return { hash: sha256(code), upgrade: way?.name ?? null, functions: list };
  },

  async preview(context) {
    const { args, options, engine, say } = context;
    const [source, ...names] = args;
    const fleet = /^[CG][A-Z2-7]{55}\//.test(source ?? "");
    const { code, number } = fleet
      ? await nextOfFleet(context, source)
      : { code: await codeFrom(context, source), number: 0 };
    need(names[0], "the functions to guard");
    const all = functions(code);
    const { rule, doors } = ruleFrom(options, all, names);
    const patched = engine.patch(code, doors, rule, number);
    const open = leftOpen(all, doors, rule);
    say(
      fleet ? `The next patch of this fleet, number ${number}.` : "As the first patch of a fleet.",
    );
    say(`${describe(rule, doors)}: ${patched.length - code.length} bytes more.`);
    if (open.length > 0) say(`Still open, with the same arguments: ${open.join(", ")}.`);
    say(`sha256 before ${hex(sha256(code))}\nsha256 after  ${hex(sha256(patched))}`);
    for (const guard of compare(code, patched).added) {
      say(`\nThe guard of ${guard.door}, ${guard.bytes.length} bytes:`);
      for (const { depth, code: line, note } of guard.listing) {
        say(`  ${"  ".repeat(depth)}${line}${note ? `    ;; ${note}` : ""}`);
      }
    }
    if (options.out) {
      writeFileSync(options.out, patched);
      say(`\nWritten to ${options.out}`);
    }
    const bytes = patched.length - code.length;
    return { guard: number, before: sha256(code), after: sha256(patched), bytes };
  },

  async compare(context) {
    const { args, say } = context;
    const [before, after] = await Promise.all([
      codeFrom(context, args[0]),
      codeFrom(context, args[1]),
    ]);
    const { untouched, added, surprises } = compare(before, after);
    say(`${untouched} functions are identical to the byte, ${added.length} guards were added.`);
    for (const guard of added) say(`  a guard on ${guard.door}, ${guard.bytes.length} bytes`);
    for (const surprise of surprises) say(`  NOT A PATCH: ${surprise}`);
    return { untouched, guards: added.map((guard) => guard.door), surprises };
  },

  async status({ args, cliquet, say }) {
    const tag = need(args[0], "the fleet");
    const [fleet, code] = await Promise.all([
      cliquet.read("fleet", { tag }),
      cliquet.read("live_code", { tag }),
    ]);
    const { config, guards } = fleet;
    say(`${tag} runs ${hex(code)}`);
    say(`Guardians, each alone: ${config.guardians.join(", ")}`);
    say(
      `Signers, ${config.threshold} of ${config.signers.length}, then ${config.delay} seconds: ${config.signers.join(", ")}`,
    );
    say(`Out of reach of the guardians: ${config.protected.join(", ")}`);
    say(guards.length === 0 ? "No guard in force." : "Guards in force:");
    for (const { number, rule, doors, guardian, installed_at } of guards) {
      const when = new Date(Number(installed_at) * 1000).toISOString();
      say(`  ${number}. ${describe(rule, doors)}, by ${guardian} on ${when}`);
    }
    return { tag, code, ...fleet };
  },

  async verify({ args, cliquet, engine, say }) {
    const { original, live, guards } = await verify(cliquet, engine, need(args[0], "the fleet"));
    say(`Before any guard: ${original}`);
    for (const { number, rule, doors, after } of guards) {
      say(`+ guard ${number}, ${describe(rule, doors)}: ${hex(after)}`);
    }
    say(`Running now:      ${live}\nRebuilt here, byte for byte. Nothing else was added.`);
    return { original, live, guards: guards.length };
  },

  async open(context) {
    const { args, options, cliquet, say } = context;
    const name = need(args[0], "a name for the fleet");
    const code = await codeFrom(context, args[1]);
    const config = JSON.parse(readFileSync(need(options.config, "--config"), "utf8"));
    const receipt = await cliquet.open(key(), name, code, {
      ...config,
      delay: BigInt(config.delay),
    });
    say(`The fleet is ${receipt.value}. Transaction ${receipt.hash}`);
    return { fleet: receipt.value, transaction: receipt.hash };
  },

  async adopt(context) {
    const { args, network, cliquet, say } = context;
    const tag = need(args[0], "the fleet");
    const member = need(args[1], "the contract to bring in");
    const code = await network.codeOf(member);
    const way = upgradeOf(functions(code));
    if (!way) throw new Error("No function of this contract takes the hash of new code.");
    const operator = key();
    // After the hash, upgrade functions usually ask who is calling.
    const more = way.inputs.slice(1).map(({ name, type }) => {
      if (type === "Address") return Address.fromString(operator.publicKey()).toScVal();
      throw new Error(
        `${signature(way)}: we do not know what to give for ${name}. Use the library.`,
      );
    });
    const receipt = await cliquet.adopt(operator, tag, member, way.name, more);
    say(`${member} is in the fleet ${tag}. Transaction ${receipt.hash}`);
    return { transaction: receipt.hash };
  },

  async close(context) {
    const [tag, ...names] = context.args;
    need(names[0], "the fleet and the functions to close");
    return patch(context, tag, names, {});
  },

  async cap(context) {
    const [tag, total, ...names] = context.args;
    need(names[0], "the fleet, the total and the functions to cap");
    return patch(context, tag, names, { cap: total, per: context.options.per });
  },

  async distinct(context) {
    const [tag, ...names] = context.args;
    need(names[0], "the fleet and the functions, as in swap:token_in:token_out");
    return patch(context, tag, names, { distinct: true });
  },

  async without(context) {
    const [tag, what, ...names] = context.args;
    need(names[0], "the fleet, what to refuse, as in request_type=4, and the functions");
    return patch(context, tag, names, { without: what });
  },

  async propose({ args, cliquet, say }) {
    const [tag, what, value] = args;
    const signer = key();
    const given = need(value, "what to propose");
    /** @type {Record<string, () => any>} */
    const actions = {
      lift: () => ({ tag: "Lift", values: [Number(given)] }),
      replace: () => ({ tag: "Replace", values: [Uint8Array.from(Buffer.from(given, "hex"))] }),
      configure: () => {
        const config = JSON.parse(readFileSync(given, "utf8"));
        return { tag: "Configure", values: [{ ...config, delay: BigInt(config.delay) }] };
      },
    };
    if (!Object.hasOwn(actions, what)) throw new Error("Propose to lift, replace or configure.");
    const receipt = await cliquet.propose(signer, tag, actions[what]());
    say(`Proposal ${receipt.value}. Transaction ${receipt.hash}`);
    return { proposal: receipt.value, transaction: receipt.hash };
  },

  approve: (context) => decide(context, "approve"),
  execute: (context) => decide(context, "execute"),
  cancel: (context) => decide(context, "cancel"),

  async watch(context) {
    const { args, options, cliquet, deployed, say } = context;
    const [tag, ...names] = args;
    need(names[0], "the fleet and the functions to patch");
    const vaults = need(options.vault, "--vault, the contracts to look at");
    const all = functions(await codeOfFleet(context, tag));
    const { rule, doors } = ruleFrom(options, all, names);
    const bot = new Watchman(cliquet, key(), {
      tag,
      vaults: /** @type {any} */ (vaults),
      signals: signalsFrom(options, deployed.token),
      window: Number(options.window),
      doors,
      rule,
    });
    const { fee, purse } = await bot.rehearse();
    say(
      `${clock()} On guard. A patch would cost about ${xlm(fee)}, and the key holds ${xlm(purse)}.`,
    );
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    const alert = async (/** @type {string} */ text) => {
      say(`${clock()} ${text}`);
      if (!options.webhook) return;
      const body = JSON.stringify({ text, content: text });
      const headers = { "content-type": "application/json" };
      await fetch(options.webhook, { method: "POST", headers, body }).catch((e) =>
        say(`${clock()} The webhook did not answer: ${e.message}`),
      );
    };
    await bot.run({
      signal: stop.signal,
      onPatch: ({ vault, what }, { hash }) => {
        const where = vault ?? "The vaults together";
        const patched = describe(rule, bot.orders.doors);
        alert(`${where} ${what}. Patched ${tag}: ${patched}. Transaction ${hash}`);
      },
      onTrouble: (e) => say(`${clock()} ${e.message}`),
    });
    say(`${clock()} Off duty.`);
  },

  async drill({ network, deployed, say }) {
    const { watchman } = await import("../scripts/stories.mjs");
    const { name } = network.settings;
    say(`Three vaults on the ${name} network, a bot with the guardian's key, and a thief…\n`);
    // On the practice network a ledger closes at once. The thief waits as long as on a real one.
    const pace = name === "practice" ? 5000 : 0;
    const stage = { net: network, deployed, log: () => {}, delay: 0, pace };
    const { steps, reaction } = await watchman(stage);
    for (const { what, result, tx } of steps) {
      say(result === "ok" || result === "checked" ? what : `${what}: refused, ${result}`);
      const link = tx && network.link("tx", tx);
      if (link) say(`  ${link}`);
    }
    return { reaction, steps };
  },
};
