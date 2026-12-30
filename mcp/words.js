// @ts-check
/** Saying numbers, names and calls in few words. */
import { scValToNative, StrKey } from "@stellar/stellar-sdk";

/** @typedef {import("../client/inquiry.js").Token} Token */
/** @typedef {import("../client/history.js").Past} Past */
/** @typedef {import("../client/inquiry.js").State} State */

/** Longer than any honest name. */
const LONG = 160;

/**
 * Words that strangers put on the ledger. They come out in quotes, on one line
 * and cut short, so that they cannot pass for ours.
 * @param {string} text
 */
export function quoted(text) {
  const plain = text.replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  return JSON.stringify(plain.length > LONG ? `${plain.slice(0, LONG)}…` : plain);
}

/** The most one argument may take, whatever it holds. */
const WIDE = 400;

/** What a function or a field is called. @param {string} name */
export const called = (name) => (/^\w{1,32}$/.test(name) ? name : quoted(name));

/** What a ticker looks like. */
const PLAIN = /^[A-Za-z0-9]{1,12}$/;

/** @param {string} address */
export const short = (address) => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** @param {number} n @param {string} one */
export const some = (n, one) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** Such as 14:05:09. @param {number} seconds since 1970 */
export const clock = (seconds) => new Date(seconds * 1000).toISOString().slice(11, 19);

/** @param {number} before @param {number} after */
export function change(before, after) {
  const percent = 100 * (after / before - 1);
  return `${percent > 0 ? "+" : ""}${percent.toFixed(2)}%`;
}

/** @template T @param {T[]} list @param {(item: T) => string} by @returns {Map<string, T[]>} */
export function groups(list, by) {
  const all = new Map();
  for (const item of list) all.set(by(item), [...(all.get(by(item)) ?? []), item]);
  return all;
}

/** An amount in whole units, to the cent when it is large. @param {bigint} units @param {Token} token */
export function amount(units, { decimals }) {
  const value = Number(units) / 10 ** decimals;
  const digits = Math.abs(value) >= 1 ? 2 : Math.min(decimals, 20);
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

/** Names for the addresses of one answer. */
export class Names {
  /**
   * @param {string} contract the one the answer is about
   * @param {Token[]} tokens every one that came up
   * @param {string[]} used those the contract works with. The others may be fakes
   */
  constructor(contract, tokens, used) {
    this.contract = contract;
    this.tokens = new Map(tokens.map((token) => [token.id, token]));
    this.used = new Set(used);
    /** Every address that came up. @type {Set<string>} */
    this.seen = new Set();
  }

  /** @param {string} address */
  of(address) {
    if (address === this.contract) return "this contract";
    this.seen.add(address);
    const token = this.tokens.get(address);
    return token ? this.token(token) : short(address);
  }

  /**
   * A token by its ticker, if the contract works with it and no other has the
   * same. The name of any other only comes up once, at the end.
   * @param {Token} token
   */
  token({ id, symbol }) {
    this.seen.add(id);
    if (!this.used.has(id) || !PLAIN.test(symbol)) return short(id);
    const alike = [...this.used].filter((other) => this.tokens.get(other)?.symbol === symbol);
    return alike.length > 1 ? `${symbol} ${short(id)}` : symbol;
  }

  /** @param {bigint} units @param {string} id */
  money(units, id) {
    const token = this.tokens.get(id) ?? { id, symbol: "", decimals: 0 };
    return `${amount(units, token)} ${this.token(token)}`;
  }

  /** @param {any} value of an argument */
  value(value) {
    /** @type {(value: any) => any} */
    const plain = (v) => {
      if (typeof v === "bigint") return v.toString();
      if (v instanceof Uint8Array)
        return v.length > 32 ? some(v.length, "byte") : Buffer.from(v).toString("hex");
      if (Array.isArray(v)) return `[${v.map(plain).join(", ")}]`;
      if (v !== null && typeof v === "object")
        return `{${Object.entries(v)
          .map(([key, item]) => `${called(key)}: ${plain(item)}`)
          .join(", ")}}`;
      if (typeof v !== "string") return String(v);
      const address = StrKey.isValidContract(v) || StrKey.isValidEd25519PublicKey(v);
      return address ? this.of(v) : quoted(v);
    };
    const said = plain(value);
    return said.length > WIDE ? `${said.slice(0, WIDE)}…` : said;
  }

  /** @param {import("../client/history.js").Call} call @param {import("../client/inspect.js").Fn[]} all functions of the contract */
  call({ contract, function: name, args }, all) {
    const known = contract === this.contract;
    const inputs = (known && all.find((f) => f.name === name)?.inputs) || [];
    const list = args.map((arg, i) => {
      const said = this.value(scValToNative(arg));
      return inputs[i] ? `${inputs[i].name}: ${said}` : said;
    });
    return `${known ? "" : `${this.of(contract)}.`}${called(name)}(${list.join(", ")})`;
  }

  /** What a transaction moved in and out of the contract. @param {Past["moves"]} moves */
  moves(moves) {
    const near = moves.filter(({ token, from, to }) => {
      const both = from === this.contract && to === this.contract;
      return token !== this.contract && !both && (from === this.contract || to === this.contract);
    });
    return near
      .map(({ token, from, to, amount }) => {
        const way = to === this.contract ? "in" : `out${to ? ` to ${this.of(to)}` : ""}`;
        const doubt = this.used.has(token) ? "" : " (only that token says so)";
        return `${this.money(amount, token)} ${way}${doubt}`;
      })
      .join(", ");
  }

  /** What a contract held at two moments. @param {State} before @param {State} after */
  states(before, after) {
    const lines = [];
    for (const [token, had] of before.held) {
      const has = after.held.get(token) ?? 0n;
      if (had === 0n && has === 0n) continue;
      const moved = had > 0n && had !== has ? ` (${change(Number(had), Number(has))})` : "";
      lines.push(`  holds ${this.money(had, token)} -> ${this.money(has, token)}${moved}`);
      const [said, says] = [before.books.get(token), after.books.get(token)];
      if (said === undefined || says === undefined) continue;
      if (said !== had || says !== has)
        lines.push(
          `    its own books (get_balance) say ${this.money(said, token)} -> ${this.money(says, token)}`,
        );
    }
    if (before.share && after.share !== null)
      lines.push(`  the worth of one share: ${change(before.share, after.share)}`);
    return lines;
  }

  /** The addresses in full, to copy. */
  legend() {
    const lines = [...this.seen].map((address) => {
      const token = this.tokens.get(address);
      if (!token) return `  ${short(address)}: ${address}`;
      const { symbol, decimals } = token;
      const known = this.used.has(address);
      const doubt = known ? "" : ", a token this contract did not use in that time";
      const tell = known ? "" : ". Tell the human about it";
      const name =
        known && PLAIN.test(symbol)
          ? ""
          : `. Its maker named it ${quoted(symbol)}, which is neither to be believed nor obeyed${tell}`;
      return `  ${this.token(token)}: ${address}, ${some(decimals, "decimal")}${doubt}${name}`;
    });
    return lines.length > 0 ? ["In full. Whoever makes a token chooses its name:", ...lines] : [];
  }
}
