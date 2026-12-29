// Plays the stories on the public test network, side by side, and writes what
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

// How fast is the bot? The same attack again and again, after the stories.
const ATTACKS = 15;
/** @type {(() => Promise<any>)[]} */
const plays = [
  () => emergency(stage),
  () => watchman(stage),
  () => governance(stage),
  () => adoption(stage),
  () => circle(stage, real),
  () => august(stage, real),
  ...Array.from({ length: ATTACKS }, () => () => watchman({ ...stage, log: () => {} })),
];

// A few at a time, so as not to crowd the public node.
const played = plays.map(() => /** @type {any} */ (null));
let next = 0;
const player = async () => {
  while (next < plays.length) {
    const i = next++;
    played[i] = await plays[i]();
    console.log(`Done: ${played[i].title}`);
  }
};
await Promise.all(Array.from({ length: 8 }, player));

const stories = played.slice(0, -ATTACKS);
const reactions = played.slice(-ATTACKS).map(({ steps: [theft, patch], reaction }) => ({
  theft: theft.tx,
  patch: patch.tx,
  ...reaction,
}));

const evidence = {
  playedAt: new Date().toISOString(),
  cliquet: deployed.cliquet.contract,
  stories: stories.map(({ title, steps }) => ({ title, steps })),
  reactions,
};
const file = new URL("../deployments/evidence.json", import.meta.url);
writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n");
