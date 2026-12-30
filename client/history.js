// @ts-check
/**
 * What happened around a contract lately, read from the public ledger: who
 * called it, what they asked for, the money that moved, and what every entry
 * said before. No key is needed.
 */
import {
  Address,
  Contract as Id,
  nativeToScVal,
  scValToNative,
  StrKey,
  xdr,
} from "@stellar/stellar-sdk";

/** @typedef {import("./network.js").Network} Network */
/** @typedef {import("@stellar/stellar-sdk").xdr.ScVal} ScVal */
/** @typedef {{ contract: string, function: string, args: ScVal[], depth: number }} Call */
/** @typedef {{ token: string, from: string | null, to: string | null, amount: bigint }} Move null for money printed or burnt */
/**
 * @typedef {object} Past a transaction that went through
 * @property {string} hash
 * @property {number} ledger
 * @property {number} order in that ledger
 * @property {number} time in seconds
 * @property {string} by the account that sent it
 * @property {string | null} memo words the sender chose, so not to be believed
 * @property {xdr.Operation | null} operation its contract call
 * @property {Call[]} calls to any contract, in order, the first one from outside
 * @property {Move[]} moves
 * @property {Map<string, string | null>} before entries it changed, as they were, null if they
 *   did not exist, by key. Keys and values are in base64.
 * @property {Map<string, string | null>} after the same entries, as it left them
 */
/** @typedef {{ all: Past[], complete: boolean, notes: string[] }} History oldest first */

/** How many ledgers to ask about at once. Public nodes refuse to search many more. */
const STRETCH = 2_000;
/** A public node takes about this long to close a ledger, in seconds. */
export const PACE = 5;
/** More transactions than this would take too long to read and to play again. */
const MOST = 200;

const base64 = (/** @type {{ toXdr(format: "base64"): string }} */ value) => value.toXdr("base64");
const symbol = (/** @type {string} */ text) => base64(xdr.ScVal.scvSymbol(text));
/** @param {any} account of a transaction */
const accountOf = (account) =>
  StrKey.encodeEd25519PublicKey((account.med25519?.ed25519 ?? account.ed25519).value);

/** Where an entry is, from what it says. Null for kinds a contract cannot touch. @param {any} data */
export function keyOf({ type, value }) {
  const { LedgerKey } = xdr;
  switch (type) {
    case "account":
      return LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: value.accountId }));
    case "trustline":
      return LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({ accountId: value.accountId, asset: value.asset }),
      );
    case "contractData": {
      const { contract, key, durability } = value;
      return LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract, key, durability }));
    }
    case "contractCode":
      return LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: value.hash }));
    default:
      return null;
  }
}

/**
 * What each entry said before a transaction, and after it.
 * @param {any} meta @returns {Pick<Past, "before" | "after">}
 */
function entriesAround({ value: meta }) {
  /** @type {Past["before"]} */
  const before = new Map();
  /** @type {Past["after"]} */
  const after = new Map();
  const changes = [
    ...meta.txChangesBefore,
    ...meta.operations.flatMap((/** @type {any} */ operation) => operation.changes),
    ...meta.txChangesAfter,
  ];
  for (const { type, value } of changes) {
    // The state of an entry comes first, then what became of it.
    const removed = type === "ledgerEntryRemoved";
    const key = removed ? value : keyOf(value.data);
    if (!key) continue;
    const name = base64(key);
    const entry = removed ? null : base64(value.data);
    if (!before.has(name)) before.set(name, type === "ledgerEntryState" ? entry : null);
    if (type !== "ledgerEntryState") after.set(name, entry);
  }
  return { before, after };
}

/** The money an event talks about, if it does. @param {any} event @returns {Move | null} */
export function moveOf({ contractId, body }) {
  if (!contractId) return null;
  const { topics, data } = body.value;
  const [what, ...who] = topics.map(scValToNative);
  if (!["transfer", "mint", "burn"].includes(what)) return null;
  const value = scValToNative(data);
  const amount = value?.amount ?? value;
  const people = who.filter(
    (/** @type {any} */ name) => typeof name === "string" && isAddress(name),
  );
  if (typeof amount !== "bigint" || people.length === 0) return null;
  const token = Address.contract(contractId.value).toString();
  const [first, last] = [people[0], /** @type {string} */ (people.at(-1))];
  if (what === "mint") return { token, from: null, to: last, amount };
  if (what === "burn") return { token, from: first, to: null, amount };
  return people.length === 2 ? { token, from: first, to: last, amount } : null;
}

/** @param {string} text */
const isAddress = (text) => StrKey.isValidContract(text) || StrKey.isValidEd25519PublicKey(text);

/** The calls inside a transaction, from what a node noticed while it ran. @param {any[]} events */
function callsIn(events) {
  /** @type {Call[]} */
  const calls = [];
  let depth = 0;
  for (const { event } of events) {
    const { topics, data } = event.body.value;
    const what = topics[0].type === "scvSymbol" && scValToNative(topics[0]);
    if (what === "fn_return") depth--;
    if (what !== "fn_call" || topics.length !== 3) continue;
    calls.push({
      contract: Address.contract(topics[1].value.value ?? topics[1].value).toString(),
      function: String(scValToNative(topics[2])),
      args: data.type === "scvVoid" ? [] : data.type === "scvVec" ? [...data.value] : [data],
      depth: depth++,
    });
  }
  return calls;
}

/** Whether a transaction could read or write a contract. @param {any} tx @param {string} key of the contract */
function touches({ ext }, key) {
  if (ext.type !== "sorobanData") return false;
  const { readOnly, readWrite } = ext.sorobanData.resources.footprint;
  return [...readOnly, ...readWrite].some((entry) => base64(entry) === key);
}

/** The transaction of an envelope, whoever paid for it. @param {any} envelope */
const inside = (envelope) =>
  envelope.type === "envelopeTypeTxFeeBump"
    ? envelope.value.tx.innerTx.value.tx
    : envelope.value.tx;

/**
 * Reads one transaction. Null if the network does not know it, or if it failed.
 * @param {Network} network @param {string} hash
 * @returns {Promise<Past & { envelope: any } | null>}
 */
export async function past(network, hash) {
  const seen = /** @type {any} */ (await network.server.getTransaction(hash));
  if (seen.status !== "SUCCESS") return null;
  const tx = inside(seen.envelopeXdr);
  const [operation] = tx.operations;
  const call = operation.body.type === "invokeHostFunction" ? operation : null;
  let calls = callsIn(seen.diagnosticEventsXdr ?? []);
  const { hostFunction } = call?.body.value ?? {};
  if (calls.length === 0 && hostFunction?.type === "hostFunctionTypeInvokeContract") {
    const { contractAddress, functionName, args } = hostFunction.value;
    const contract = Address.fromScAddress(contractAddress).toString();
    calls = [{ contract, function: String(functionName), args: [...args], depth: 0 }];
  }
  const events = seen.events.contractEventsXdr.flat();
  return {
    hash,
    ledger: seen.ledger,
    order: seen.applicationOrder,
    time: Number(seen.createdAt),
    by: accountOf(operation.sourceAccount ?? tx.sourceAccount),
    memo: tx.memo.type === "memoText" ? String(tx.memo.value) : null,
    operation: call,
    calls,
    moves: events.map(moveOf).filter((/** @type {Move | null} */ move) => move !== null),
    ...entriesAround(seen.resultMetaXdr),
    envelope: tx,
  };
}

/**
 * The transactions that called a contract, or moved its money, since a ledger.
 * @param {Network} network @param {string} contract @param {number} since
 * @returns {Promise<History>}
 */
export async function history(network, contract, since) {
  const { latestLedger, oldestLedger } = await network.server.getHealth();
  const start = Math.max(since, oldestLedger + 1, 1);
  const me = base64(nativeToScVal(contract, { type: "address" }));
  /** @type {any[]} */
  const filters = [
    { type: "contract", contractIds: [contract] },
    {
      type: "contract",
      topics: [
        [symbol("transfer"), me, "**"],
        [symbol("transfer"), "*", me, "**"],
      ],
    },
  ];
  const stretches = [];
  for (let from = start; from <= latestLedger; from += STRETCH) {
    const endLedger = Math.min(from + STRETCH, latestLedger + 1);
    stretches.push(eventsBetween(network, filters, from, endLedger));
  }
  /** @type {string[]} */
  const notes = [];
  if (start > since) notes.push("The node has forgotten what happened before that.");
  const spoken = new Set((await Promise.all(stretches)).flat());
  // The latest ones matter most.
  let complete = start <= since;
  const cut = (/** @type {string[]} */ hashes) => {
    if (hashes.length <= MOST) return hashes;
    complete = false;
    notes.push(`There were more than ${MOST} transactions. Only the latest ones are here.`);
    return hashes.slice(-MOST);
  };
  const found = await inTurn(cut([...spoken]), (hash) => past(network, hash));

  // A call that says nothing leaves no event. Whoever made it probably made
  // others that did, so we look at what else these people sent.
  const people = [...new Set(found.flatMap((tx) => (tx ? [tx.by] : [])))];
  const key = base64(new Id(contract).getFootprint());
  const quiet = await network.sentBy(people, start).catch(() => {
    notes.push("Calls that leave no event could not be looked for.");
    return /** @type {string[]} */ ([]);
  });
  const more = await inTurn(
    quiet.filter((hash) => !spoken.has(hash)).slice(-MOST),
    async (hash) => {
      const tx = await past(network, hash);
      return tx && tx.ledger >= start && touches(tx.envelope, key) ? tx : null;
    },
  );
  const all = [...found, ...more]
    .filter((tx) => tx !== null)
    .sort((a, b) => a.ledger - b.ledger || a.order - b.order);
  return { all, complete, notes };
}

/** The transactions behind some events. @param {Network} network @param {any[]} filters @param {number} startLedger @param {number} endLedger */
async function eventsBetween(network, filters, startLedger, endLedger) {
  const limit = 1_000;
  /** @type {any} */
  let request = { startLedger, endLedger, filters, limit };
  const hashes = [];
  while (true) {
    const { events, cursor } = await network.server.getEvents(request);
    hashes.push(...events.map(({ txHash }) => txHash));
    if (events.length < limit) return hashes;
    request = { cursor, filters, limit };
  }
}

/** A few at a time, in order, so as not to crowd a public node. @template T, R @param {T[]} items @param {(item: T) => Promise<R>} work */
async function inTurn(items, work) {
  /** @type {R[]} */
  const done = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      done[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return done;
}
