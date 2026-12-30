// @ts-check
/**
 * What a transaction did to a contract, and what would have happened if a rule
 * had been there. Both answers come from playing the real calls again on a
 * copy, from the state the ledger had before them.
 */
import { contract as sdk, nativeToScVal, Operation, scValToNative } from "@stellar/stellar-sdk";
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

  /** The tokens that moved in or out of a contract. @param {string} contract @param {{ moves: Move[] }[]} all */
  tokensMoved(contract, all) {
    const moves = all.flatMap(({ moves }) => moves);
    const near = moves.filter(({ from, to }) => from === contract || to === contract);
    return [...new Set(near.map(({ token }) => token))].filter((token) => token !== contract);
  }

  /**
   * What a contract owns on a copy and, if it has shares, what one is worth:
   * the product of what it owns, each to the power of its weight, for each
   * share. Pools with weights say them. The others count every token the same.
   * @param {Copy} copy @param {string} contract @param {sdk.Spec} spec @param {string[]} tokens
   * @returns {Promise<State>}
   */
  async state(copy, contract, spec, tokens) {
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
    if (!supply) return state;
    const issued = Number(await copy.read(contract, supply));
    const owned = tokens.filter((token) => /** @type {bigint} */ (held.get(token)) > 0n);
    if (!(issued > 0) || owned.length === 0) return state;
    /** @type {number[]} */
    const weights = [];
    for (const token of owned) {
      const known = names.includes("get_normalized_weight");
      const said = known && (await copy.read(contract, "get_normalized_weight", [address(token)]));
      weights.push(Number(said || 1));
    }
    const total = weights.reduce((a, b) => a + b, 0);
    const worth = owned.reduce(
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
   * @param {string[]} tokens to follow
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
   * What a contract had when a period began, and what it has now.
   * @param {string} contract @param {Past[]} past
   */
  async overview(contract, past) {
    const { code } = await this.codeThen(contract, past);
    const spec = sdk.Spec.fromWasm(code);
    const tokens = this.tokensMoved(contract, past);
    const [then, now] = await Promise.all([this.copy(), this.copy()]);
    then.rewind(past);
    const [before, after] = await Promise.all(
      [then, now].map((copy) => this.state(copy, contract, spec, tokens)),
    );
    return { code, before, after };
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
    const tokens = this.tokensMoved(contract, [tx]);
    // A pool can lose the value of a share without any money moving.
    const listed = await copy.read(contract, "get_tokens").catch(() => null);
    for (const token of Array.isArray(listed) ? listed : [])
      if (!tokens.includes(token)) tokens.push(token);
    const before = await this.state(copy, contract, spec, tokens);
    const { ledger, time } = tx;
    const outcome = tx.operation && (await copy.play(tx.operation, tx.by, { ledger, time }));
    const after = await this.state(copy, contract, spec, tokens);
    const faithful = Boolean(outcome?.ok) && sameMoves(outcome?.moves ?? [], tx.moves);
    return { code, fleet, before, after, faithful };
  }

  /**
   * What each rule would have changed to a period.
   * @param {string} contract @param {Past[]} all oldest first
   * @param {{ doors: Door[], rule: Rule }[]} patches
   * @param {{ function: string, args: any, by: string }[]} [more] calls to try at the end
   */
  async compare(contract, all, patches, more = []) {
    // Before it was born, there is nothing to patch.
    const born = all.findLastIndex(({ before }) => before.get(instanceKey(contract)) === null);
    const past = all.slice(born + 1);
    const { code, number, fleet } = await this.codeThen(contract, past);
    const tokens = this.tokensMoved(contract, past);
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
    return { fleet, past, without, worlds, faithful, tokens };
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
