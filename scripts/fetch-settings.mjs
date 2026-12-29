// Copies the limits and prices of the public test network, so that the local
// network answers with the same ones.
import { writeFileSync } from "node:fs";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { TESTNET } from "../client/network.js";

/** Limits, prices, cost model and lifetimes. The other settings are not used by the engine. */
const NEEDED = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15];
const keys = NEEDED.map((id) => {
  const bytes = new Uint8Array(8);
  bytes[3] = 8; // CONFIG_SETTING
  bytes[7] = id;
  return xdr.LedgerKey.fromXdr(bytes);
});
const { entries } = await new rpc.Server(TESTNET.rpcUrl)._getLedgerEntries(...keys);
const settings = entries.map(({ key, xdr }) => ({ key, value: xdr }));
const file = new URL("../crates/local-network/settings.json", import.meta.url);
writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
console.log(`${settings.length} settings`);
