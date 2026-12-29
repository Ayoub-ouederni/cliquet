// Reads the theft of August 2026 on the public network, and writes it to
// deployments/august-2026.json for the page. It only reads.
import { writeFileSync } from "node:fs";

const HORIZON = "https://horizon.stellar.org";
const THIEF = "GCENJ4XBLXCPENO7HOIKD2DBAOBUOFZWS2DRHMCCDKC3PQYNSSGHWYHC";
const POOL = "CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM";

/** An amount as Horizon writes it, in the smallest unit. @param {string} text */
const units = (text) => {
  const [whole, part = ""] = text.split(".");
  return BigInt(whole + part.padEnd(7, "0"));
};

const answer = await fetch(`${HORIZON}/accounts/${THIEF}/operations?limit=200&order=asc`);
if (!answer.ok) throw new Error(`Horizon answered ${answer.status}`);
const { _embedded } = await answer.json();

const thefts = [];
let start = 0;
for (const operation of _embedded.records) {
  const moves = (operation.asset_balance_changes ?? []).filter(
    ({ from, to }) => from === POOL || to === POOL,
  );
  if (moves.length === 0) continue;
  // What left the pool, less what the thief put in along the way.
  const usdc = moves
    .filter(({ asset_code }) => asset_code === "USDC")
    .reduce((sum, { from, amount }) => sum + (from === POOL ? units(amount) : -units(amount)), 0n);
  const time = Date.parse(operation.created_at);
  start ||= time;
  const seconds = (time - start) / 1000;
  thefts.push({ seconds, usdc: Number(usdc) / 1e7, tx: operation.transaction_hash });
}

const file = new URL("../deployments/august-2026.json", import.meta.url);
const record = { pool: POOL, thief: THIEF, start: new Date(start).toISOString(), thefts };
writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
const total = thefts.reduce((sum, { usdc }) => sum + usdc, 0);
console.log(`${thefts.length} transactions, ${total.toFixed(2)} USDC`);
