// Installs everything the demo needs on the public test network, and writes
// deployments/testnet.json.
import { writeFileSync } from "node:fs";
import { install } from "../client/install.js";
import { Network, TESTNET } from "../client/network.js";
import { artifact, xlmContract } from "../client/node.js";

/** 60 days. The test network forgets a contract left alone after 7. */
const LIFETIME = 60 * 17_280;

const network = new Network(TESTNET);
const installed = await install(network, artifact, xlmContract(TESTNET.passphrase), LIFETIME);
const { latestLedger } = await network.server.getHealth();
const record = {
  ...installed,
  deployedAt: new Date().toISOString(),
  aliveUntilLedger: latestLedger + LIFETIME,
};
const text = JSON.stringify(record, null, 2) + "\n";
writeFileSync(new URL("../deployments/testnet.json", import.meta.url), text);
console.log(text);
