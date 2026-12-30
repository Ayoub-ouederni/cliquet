// Plays the stories on the public test network, side by side, and writes what
// happened to deployments/evidence.json and to the links of the README. Refusals
// are sent too, so each one is a failed transaction anyone can look up.
// With the names of some stories, such as `lentKey`, it only plays those again.
import { readFileSync, writeFileSync } from "node:fs";
import { Network, TESTNET } from "../client/network.js";
import { deployment } from "../client/node.js";
import { Toolbox } from "../mcp/tools.js";
import {
  adoption,
  august,
  circle,
  emergency,
  governance,
  lentKey,
  prevention,
  watchman,
} from "./stories.mjs";

const deployed = deployment("testnet");
const stage = { net: new Network(TESTNET), deployed, log: console.log, delay: 20 };
const real = (name) =>
  new Uint8Array(readFileSync(new URL(`../tests/real/${name}.wasm`, import.meta.url)));

/** @type {Record<string, () => Promise<any>>} */
const all = {
  emergency: () => emergency(stage),
  watchman: () => watchman(stage),
  governance: () => governance(stage),
  prevention: () => prevention(stage),
  adoption: () => adoption(stage),
  circle: () => circle(stage, real),
  august: () => august(stage, real),
  lentKey: () => lentKey(stage, Toolbox),
};
const only = process.argv.slice(2);
const names = only.length > 0 ? only : Object.keys(all);

// How fast is the bot? The same attack again and again, after the stories.
const ATTACKS = only.length > 0 ? 0 : 15;
/** @type {(() => Promise<any>)[]} */
const plays = [
  ...names.map((name) => all[name]),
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

const file = new URL("../deployments/evidence.json", import.meta.url);
const before = JSON.parse(readFileSync(file, "utf8"));
const stories = played.slice(0, names.length).map(({ title, steps }) => ({ title, steps }));
const reactions = played.slice(names.length).map(({ steps: [theft, patch], reaction }) => ({
  theft: theft.tx,
  patch: patch.tx,
  ...reaction,
}));
// A story played alone takes its old place, or the last one.
const kept = before.stories.map(
  (/** @type {any} */ old) => stories.find(({ title }) => title === old.title) ?? old,
);
const evidence =
  only.length > 0
    ? { ...before, stories: [...new Set([...kept, ...stories])] }
    : {
        playedAt: new Date().toISOString(),
        cliquet: deployed.cliquet.contract,
        stories,
        reactions,
      };
writeFileSync(file, JSON.stringify(evidence, null, 2) + "\n");

// The README links to some of these transactions. The same step of the same
// story takes the place of the old one. Costs stay as they are: only the first
// patch of its kind pays for its code, and check-evidence.mjs checks them.
const readme = new URL("../README.md", import.meta.url);
let text = readFileSync(readme, "utf8");
for (const { title, steps } of before.stories) {
  const now = evidence.stories.find((story) => story.title === title);
  if (now?.steps.length !== steps.length) continue;
  steps.forEach(({ tx }, i) => tx && (text = text.replaceAll(tx, now.steps[i].tx)));
}
writeFileSync(readme, text);
