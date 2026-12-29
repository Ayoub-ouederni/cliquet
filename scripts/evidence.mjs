// Plays the stories on the public test network, all at once, and writes what
// happened to deployments/evidence.json. Refusals are sent too, so each one is
// a failed transaction anyone can look up.
import { readFileSync, writeFileSync } from "node:fs";
import { Network, TESTNET } from "../client/network.js";
import { deployment } from "../client/node.js";
import { adoption, august, circle, emergency, governance, watchman } from "./stories.mjs";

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
  august(stage, real),
]);

// How fast is the bot? The same attack again and again, a few at a time so as
// not to crowd the public node.
const reactions = [];
while (reactions.length < 15) {
  const batch = Array.from({ length: 5 }, () => watchman({ ...stage, log: () => {} }));
  for (const { steps, reaction } of await Promise.all(batch)) {
    const [theft, patch] = steps;
    reactions.push({ theft: theft.tx, patch: patch.tx, ...reaction });
    console.log(`Attack ${reactions.length}: patched ${reaction.ledgers} ledger(s) later`);
  }
}

const evidence = {
  playedAt: new Date().toISOString(),
  cliquet: deployed.cliquet.contract,
  stories: stories.map(({ title, steps }) => ({ title, steps })),
  reactions,
};
const file = new URL("../deployments/evidence.json", import.meta.url);
writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n");
