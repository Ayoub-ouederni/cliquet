// Asks the test network about every transaction in deployments/evidence.json:
// does it exist, did it end as we say, and was it refused for the reason we
// give? Nodes only remember the reason for 7 days. After that, Horizon still
// has the outcome.
import { readFileSync } from "node:fs";
import { contract, rpc } from "@stellar/stellar-sdk";
import { GUARD_ERRORS } from "../client/refusals.js";
import { TESTNET } from "../client/network.js";
import { artifact } from "../client/node.js";

const HORIZON = "https://horizon-testnet.stellar.org";
const { stories } = JSON.parse(
  readFileSync(new URL("../deployments/evidence.json", import.meta.url), "utf8"),
);
const server = new rpc.Server(TESTNET.rpcUrl);

const numbers = new Map(Object.entries(GUARD_ERRORS).map(([n, e]) => [e.name, Number(n)]));
for (const name of ["cliquet", "demo_vault"]) {
  for (const e of contract.Spec.fromWasm(artifact(name)).errorCases()) numbers.set(String(e.name), e.value);
}

async function check({ result, tx }) {
  const seen = await server.getTransaction(tx);
  if (seen.status === "NOT_FOUND") {
    const answer = await fetch(`${HORIZON}/transactions/${tx}`);
    if (!answer.ok) return "not found";
    const { successful } = await answer.json();
    return successful === (result === "ok") ? null : `successful: ${successful}`;
  }
  if (result === "ok") return seen.status === "SUCCESS" ? null : seen.status;
  if (seen.status !== "FAILED") return seen.status;
  const events = JSON.stringify(seen.diagnosticEventsXdr ?? [], (_, v) => (typeof v === "bigint" ? String(v) : v));
  const reasons = [...events.matchAll(/\{"error":\{"contract":(\d+)\}\}/g)].map((m) => Number(m[1]));
  return reasons.includes(numbers.get(result)) ? null : `refused with ${reasons}, not ${result}`;
}

const sent = stories.flatMap((story) => story.steps).filter((step) => step.tx);
const problems = (await Promise.all(sent.map(async (s) => [s, await check(s)]))).filter(([, p]) => p);
for (const [step, problem] of problems) console.error(`${step.what} (${step.tx}): ${problem}`);
console.log(`${sent.length - problems.length} of ${sent.length} transactions are as described`);
process.exit(problems.length ? 1 : 0);
