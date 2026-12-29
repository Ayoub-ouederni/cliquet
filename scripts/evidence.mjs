// Plays the stories on the public test network, all at once, and writes what
// happened to deployments/evidence.json. Refusals are sent too, so each one is
// a failed transaction anyone can look up.
import { readFileSync, writeFileSync } from "node:fs";
import { Network, TESTNET } from "../client/network.js";
import { deployment } from "../client/node.js";
import { adoption, circle, emergency, governance, watchman } from "./stories.mjs";

const deployed = deployment("testnet");
const stage = { net: new Network(TESTNET), deployed, log: console.log, delay: 20 };
const real = (name) =>
  new Uint8Array(readFileSync(new URL(`../tests/real/${name}.wasm`, import.meta.url)));

const stories = await Promise.all([
  emergency(stage),
  watchman(stage),
  governance(stage),
  adoption(stage),
  circle(stage, real),
]);
const evidence = {
  playedAt: new Date().toISOString(),
  cliquet: deployed.cliquet.contract,
  stories: stories.map(({ title, steps }) => ({ title, steps })),
};
const file = new URL("../deployments/evidence.json", import.meta.url);
writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n");
