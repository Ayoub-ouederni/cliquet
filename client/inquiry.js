// @ts-check
/**
 * What a transaction did to a contract, and what would have happened if a rule
 * had been there. Both answers come from playing the real calls again on a
 * copy, from the state the ledger had before them.
 */
import {
  contract as sdk,
  nativeToScVal,
  Operation,
  scValToNative,
  StrKey,
} from "@stellar/stellar-sdk";
import { hex, sha256 } from "./cliquet.js";
import { Copy, instanceKey, runs } from "./copy.js";
import { history, PACE } from "./history.js";
import { explain, GUARD_ERRORS } from "./refusals.js";

/** @typedef {import("./network.js").Network} Network */
/** @typedef {import("./history.js").Past} Past */
/** @typedef {import("./history.js").History} History */
/** @typedef {import("./history.js").Move} Move */
/** @typedef {import("./copy.js").Outcome} Outcome */
/** @typedef {import("./cliquet.js").Door} Door */
/** @typedef {import("./rules.js").Rule} Rule */
/** @typedef {{ id: string, symbol: string, decimals: number }} Token `symbol` is words from the network, not to be believed */
/**
 * @typedef {object} State of a contract
 * @property {Map<string, bigint>} held what it owns, by token, as the tokens say
 * @property {Map<string, bigint>} books the same, as the contract itself says, if it does
 * @property {number | null} share what one of its shares is worth, if it has some
 */
/** @typedef {{ tokens: string[], whole: boolean }} Tokens of a contract, and whether that is all it owns */
/** @typedef {{ tx: Past, result: "passed" | "refused" | "failed", why: string | null, faithful: boolean }} Replay `refused` by a guard, or `failed` by itself. `faithful` if the same money moved as on the ledger */

const address = (/** @type {string} */ text) => nativeToScVal(text, { type: "address" });

export class Inquiry {
  /** @type {Map<string, Promise<Token>>} */
  #tokens = new Map();

  /**
   * @param {Network} network
   * @param {import("./cliquet.js").Cliquet} cliquet
   * @param {import("./engine.js").Engine} engine
   * @param {WebAssembly.Module} practice the practice network, to run copies on
   */
  constructor(network, cliquet, engine, practice) {
    this.network = network;
    this.cliquet = cliquet;
    this.engine = engine;
    this.practice = practice;
  }

  /** The fleet a contract is in, or null. @param {string} contract */
  async fleetOf(contract) {
    const found = await runs(this.network, contract);
    return "tag" in found && found.owner === this.cliquet.id ? found.tag : null;
  }

  /** What touched a contract in the last minutes. @param {string} contract @param {number} minutes */
  async recent(contract, minutes) {
    const { latestLedger } = await this.network.server.getHealth();
    return history(this.network, contract, latestLedger - Math.ceil((minutes * 60) / PACE));
  }

  /** What touched a contract since a ledger. @param {string} contract @param {number} ledger */
  since(contract, ledger) {
    return history(this.network, contract, ledger);
  }

  /** The name and the decimals a token gives itself. @param {string} id @returns {Promise<Token>} */
  token(id) {
    const ask = async (/** @type {string} */ fn) => {
      const operation = Operation.invokeContractFunction({ contract: id, function: fn, args: [] });
      const { result } = /** @type {any} */ (await this.network.simulate(operation));
      return scValToNative(result.retval);
    };
    const read = async () => {
      const [symbol, decimals] = await Promise.all([
        ask("symbol").catch(() => ""),
        ask("decimals").catch(() => 0),
      ]);
      return { id, symbol: String(symbol), decimals: Number(decimals) || 0 };
    };
    const known = this.#tokens.get(id) ?? read();
    this.#tokens.set(id, known);
    return known;
  }

  /** A copy of the present. */
  copy() {
    return Copy.of(this.network, this.practice);
  }

  /**
   * The tokens a contract works with: those it lists or, failing that, those it
   * moved itself. Being paid proves nothing, as anyone can make a contract that
   * says it paid this one, and give it the name of a real token.
   * @param {Copy} copy @param {string} contract @param {sdk.Spec} spec @param {Past[]} all
   * @returns {Promise<Tokens>}
   */
  async tokensOf(copy, contract, spec, all) {
    const names = new Set(spec.funcs().map((f) => String(f.name)));
    /** @type {any} */
    let listed = null;
    if (names.has("get_tokens")) listed = await copy.read(contract, "get_tokens");
    else if (names.has("token_0") && names.has("token_1"))
      listed = [await copy.read(contract, "token_0"), await copy.read(contract, "token_1")];
    if (Array.isArray(listed) && listed.length > 0 && listed.every(StrKey.isValidContract))
      return { tokens: [...new Set(listed)], whole: true };
    const tokens = [...new Set(all.flatMap(({ calls }) => movedBy(contract, calls)))];
    return { tokens, whole: tokens.length === 1 };
  }

  /**
   * What a contract owns on a copy and, if it has shares, what one is worth:
   * the product of what it owns, each to the power of its weight, for each
   * share. Pools with weights say them. The others count every token the same.
   * Nothing is said of a share if we may not know all that is behind it.
   * @param {Copy} copy @param {string} contract @param {sdk.Spec} spec @param {Tokens} owned
   * @returns {Promise<State>}
   */
  async state(copy, contract, spec, { tokens, whole }) {
    const names = spec.funcs().map((f) => String(f.name));
    const supply = names.find((name) => /^(get_)?total_(supply|shares)$/.test(name));
    const me = [address(contract)];
    /** @type {State} */
    const state = { held: new Map(), books: new Map(), share: null };
    const { held, books } = state;
    for (const token of tokens) {
      held.set(token, BigInt((await copy.read(token, "balance", me)) ?? 0n));
      const says = names.includes("get_balance");
      const said = says && (await copy.read(contract, "get_balance", [address(token)]));
      if (typeof said === "bigint") books.set(token, said);
    }
    if (!supply || !whole) return state;
    const issued = Number(await copy.read(contract, supply));
    if (!(issued > 0)) return state;
    /** @type {number[]} */
    const weights = [];
    for (const token of tokens) {
      const known = names.includes("get_normalized_weight");
      const said = known && (await copy.read(contract, "get_normalized_weight", [address(token)]));
      weights.push(Number(said || 1));
    }
    const total = weights.reduce((a, b) => a + b, 0);
    const worth = tokens.reduce(
      (product, token, i) => product * Number(held.get(token)) ** (weights[i] / total),
      1,
    );
    return { ...state, share: worth / issued };
  }

  /**
   * The code a contract ran when a period began.
   * @param {string} contract @param {Past[]} past since then
   */
  async codeThen(contract, past) {
    const [fleet, now] = await Promise.all([this.fleetOf(contract), this.network.codeOf(contract)]);
    if (!fleet) return { code: now, number: 0, fleet };
    const { guards, next_guard } = await this.cliquet.read("fleet", { tag: fleet });
    const later = guards.find(
      (/** @type {any} */ guard) => past.length > 0 && Number(guard.installed_at) >= past[0].time,
    );
    const code = later ? await this.network.wasmOf(hex(later.before)) : now;
    return { code, number: Number(next_guard), fleet };
  }

  /**
   * Plays a period again from its beginning, with a rule in force or without.
   * @param {string} contract @param {Past[]} past oldest first
   * @param {Uint8Array} code what the contract runs
   * @param {Tokens} tokens to follow
   */
  async replay(contract, past, code, tokens) {
    const copy = await this.copy();
    copy.rewind(past);
    await copy.install(contract, code);
    const spec = sdk.Spec.fromWasm(code);
    const before = await this.state(copy, contract, spec, tokens);
    /** @type {Map<string, string | null>} */
    const left = new Map();
    /** @type {Replay[]} */
    const replays = [];
    for (const tx of past) {
      // Something we did not see can have changed an entry since our last look,
      // such as a customer who received money.
      const elsewhere = [...tx.before].filter(
        ([key, entry]) => left.has(key) && left.get(key) !== entry,
      );
      copy.put(new Map(elsewhere));
      for (const [key, entry] of tx.after) left.set(key, entry);
      // The guards of that night are what we compare with, so they stay out.
      const governs = tx.calls[0]?.contract === this.cliquet.id;
      if (!tx.operation || governs) continue;
      const outcome = await copy.play(tx.operation, tx.by, { ledger: tx.ledger, time: tx.time });
      const faithful = outcome.ok && sameMoves(outcome.moves, tx.moves);
      replays.push({ tx, faithful, ...verdict(outcome, contract, spec) });
    }
    return { copy, spec, replays, before, after: await this.state(copy, contract, spec, tokens) };
  }

  /**
   * What a contract had when a period began, or when it was born, and what it has now.
   * @param {string} contract @param {Past[]} all oldest first
   */
  async overview(contract, all) {
    const past = sinceBirth(contract, all);
    const { code } = await this.codeThen(contract, past);
    const spec = sdk.Spec.fromWasm(code);
    const [then, now] = await Promise.all([this.copy(), this.copy()]);
    then.rewind(past);
    // A guard in force may have closed the functions we ask.
    for (const copy of [then, now]) await copy.install(contract, code);
    const tokens = await this.tokensOf(now, contract, spec, past);
    const [before, after] = await Promise.all(
      [then, now].map((copy) => this.state(copy, contract, spec, tokens)),
    );
    return { code, before, after, tokens: tokens.tokens };
  }

  /**
   * What one transaction did to a contract.
   * @param {string} contract @param {Past} tx @param {Past[]} since that one and those after it
   */
  async explain(contract, tx, since) {
    const { code, fleet } = await this.codeThen(contract, since);
    const spec = sdk.Spec.fromWasm(code);
    const copy = await this.copy();
    copy.rewind(since);
    await copy.install(contract, code);
    const tokens = await this.tokensOf(copy, contract, spec, since);
    const before = await this.state(copy, contract, spec, tokens);
    const { ledger, time } = tx;
    const outcome = tx.operation && (await copy.play(tx.operation, tx.by, { ledger, time }));
    const after = await this.state(copy, contract, spec, tokens);
    const faithful = Boolean(outcome?.ok) && sameMoves(outcome?.moves ?? [], tx.moves);
    return { code, fleet, before, after, faithful, tokens: tokens.tokens };
  }

  /**
   * What each rule would have changed to a period.
   * @param {string} contract @param {Past[]} all oldest first
   * @param {{ doors: Door[], rule: Rule }[]} patches
   * @param {{ function: string, args: any, by: string }[]} [more] calls to try at the end
   */
  async compare(contract, all, patches, more = []) {
    const past = sinceBirth(contract, all);
    const { code, number, fleet } = await this.codeThen(contract, past);
    const now = await this.copy();
    await now.install(contract, code);
    const tokens = await this.tokensOf(now, contract, sdk.Spec.fromWasm(code), past);
    const play = async (/** @type {Uint8Array} */ version) => {
      const world = await this.replay(contract, past, version, tokens);
      const tries = [];
      for (const { function: fn, args, by } of more) {
        const operation = Operation.invokeContractFunction({
          contract,
          function: fn,
          args: world.spec.funcArgsToScVals(fn, args),
        });
        tries.push(verdict(await world.copy.play(operation, by), contract, world.spec));
      }
      return { ...world, tries, code: version, hash: hex(sha256(version)) };
    };
    const without = await play(code);
    const worlds = [];
    for (const { doors, rule } of patches) {
      const world = await play(this.engine.patch(code, doors, rule, number));
      worlds.push({ doors, rule, ...world });
    }
    // Played again without any rule, everything must go as it went.
    const faithful = without.replays.every((replay) => replay.faithful);
    return { fleet, past, without, worlds, faithful, tokens: tokens.tokens };
  }
}

/**
 * How a call ended. A number only has the meaning its own contract gives it: a
 * token, or a contract of the thief, can use the same ones.
 * @param {Outcome} outcome @param {string} contract @param {sdk.Spec} spec
 * @returns {Pick<Replay, "result" | "why">}
 */
function verdict({ ok, code, origin, error }, contract, spec) {
  if (ok) return { result: "passed", why: null };
  if (code === null) return { result: "failed", why: error };
  if (origin !== contract) return { result: "failed", why: `error ${code} of ${origin}` };
  const why = explain(code, spec)?.name.replace(/\W/g, "_") ?? `error ${code}`;
  return { result: GUARD_ERRORS[code] ? "refused" : "failed", why };
}

/** What came after a contract was made, if that is in there. @param {string} contract @param {Past[]} all */
function sinceBirth(contract, all) {
  const born = all.findLastIndex(({ before }) => before.get(instanceKey(contract)) === null);
  return all.slice(born + 1);
}

/** The functions of a token that move money. */
const MOVES = /^(transfer|transfer_from|mint|burn|burn_from|clawback)$/;

/** The tokens a contract moved itself. @param {string} contract @param {Past["calls"]} calls */
function movedBy(contract, calls) {
  /** Who called at each depth. @type {string[]} */
  const above = [];
  return calls.flatMap(({ contract: token, function: name, depth }) => {
    above[depth] = token;
    return depth > 0 && above[depth - 1] === contract && MOVES.test(name) ? [token] : [];
  });
}

/** @param {Move[]} a @param {Move[]} b */
function sameMoves(a, b) {
  const list = (/** @type {Move[]} */ moves) =>
    moves.map(({ token, from, to, amount }) => [token, from, to, amount].join()).join("\n");
  return list(a) === list(b);
}

/**
 * What each party gained and lost in a contract, by token.
 * @param {string} contract @param {{ moves: Move[] }[]} all
 * @returns {Map<string, Map<string, { put: bigint, took: bigint }>>} by party, then by token
 */
export function ledgerOf(contract, all) {
  const book = new Map();
  for (const { token, from, to, amount } of all.flatMap(({ moves }) => moves)) {
    if (from === to || token === contract || (from !== contract && to !== contract)) continue;
    const who = from === contract ? to : from;
    if (!who) continue;
    if (!book.has(who)) book.set(who, new Map());
    const line = book.get(who).get(token) ?? { put: 0n, took: 0n };
    line[from === contract ? "took" : "put"] += amount;
    book.get(who).set(token, line);
  }
  return book;
}
