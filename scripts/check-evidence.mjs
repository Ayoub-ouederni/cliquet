// Asks the test network about every transaction in deployments/evidence.json:
// does it exist, did it end as we say, and was it refused for the reason we
// give? Then about every attack the bot answered: how many ledgers did it take?
// Nodes only remember transactions for 7 days. After that, Horizon still has
// the outcome, but not the reason.
import { readFileSync } from "node:fs";
import { contract, rpc } from "@stellar/stellar-sdk";
import { GUARD_ERRORS } from "../client/refusals.js";
import { contractError, TESTNET } from "../client/network.js";
import { artifact } from "../client/node.js";

const HORIZON = "https://horizon-testnet.stellar.org";
const { stories, reactions } = JSON.parse(
  readFileSync(new URL("../deployments/evidence.json", import.meta.url), "utf8"),
);
const server = new rpc.Server(TESTNET.rpcUrl);

const numbers = new Map(Object.entries(GUARD_ERRORS).map(([n, e]) => [e.name, Number(n)]));
for (const name of ["cliquet", "demo_vault"]) {
  for (const e of contract.Spec.fromWasm(artifact(name)).errorCases())
    numbers.set(String(e.name), e.value);
}

/** What the network knows about a transaction, or null. @param {string} tx */
async function look(tx) {
  const seen = await server.getTransaction(tx);
  if (seen.status !== "NOT_FOUND") {
    const code = contractError(seen.diagnosticEventsXdr ?? []);
    return { ok: seen.status === "SUCCESS", ledger: seen.ledger, code };
  }
  const answer = await fetch(`${HORIZON}/transactions/${tx}`);
  if (!answer.ok) return null;
  const { successful, ledger } = await answer.json();
  return { ok: successful, ledger, code: undefined };
}

async function checkStep({ result, tx }) {
  const seen = await look(tx);
  if (!seen) return "not found";
  if (seen.ok !== (result === "ok")) return seen.ok ? "it went through" : "it was refused";
  if (seen.ok || seen.code === undefined || seen.code === numbers.get(result)) return null;
  return `refused with ${seen.code}, not ${result}`;
}

async function checkReaction({ theft, patch, ledgers }) {
  const [before, after] = await Promise.all([look(theft), look(patch)]);
  if (!before?.ok || !after?.ok) return "not found, or refused";
  const took = after.ledger - before.ledger;
  return took === ledgers ? null : `it took ${took} ledgers, not ${ledgers}`;
}

const sent = stories.flatMap((story) => story.steps).filter((step) => step.tx);
let trouble = 0;
/** @param {any[]} items @param {(item: any) => Promise<string | null>} check @param {string} what */
async function all(items, check, what) {
  const problems = await Promise.all(items.map(check));
  problems.forEach((problem, i) => problem && console.error(JSON.stringify(items[i]), problem));
  const good = problems.filter((problem) => problem === null).length;
  console.log(`${good} of ${items.length} ${what}`);
  trouble += items.length - good;
}
await all(sent, checkStep, "transactions are as described");
await all(reactions, checkReaction, "attacks were answered as fast as described");
process.exit(trouble ? 1 : 0);
