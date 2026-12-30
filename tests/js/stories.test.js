// Every claim of the README, played on the practice network: the real Stellar
// engine, in this process, without internet.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { before, test } from "node:test";
import { artifact } from "../../client/node.js";
import { preparePractice } from "../../client/practice.js";
import {
  adoption,
  august,
  emergency,
  governance,
  lentKey,
  prevention,
  watchman,
} from "../../scripts/stories.mjs";
import { Toolbox } from "../../mcp/tools.js";

let stage;

before(async () => {
  const { network, deployed } = await preparePractice(artifact);
  // Public nodes refuse to be asked for the same entry twice at once.
  const ask = network.server.getLedgerEntries.bind(network.server);
  network.server.getLedgerEntries = (...keys) => {
    assert.equal(new Set(keys.map((key) => key.toXdr("base64"))).size, keys.length);
    return ask(...keys);
  };
  stage = { net: network, deployed, log: () => {}, delay: 2, pace: 300, every: 100 };
});

for (const story of [emergency, governance, prevention, adoption, watchman]) {
  test(story.name, async () => {
    const { steps } = await story(stage);
    assert.ok(steps.length > 5);
  });
}

test(lentKey.name, async () => {
  const { steps } = await lentKey(stage, Toolbox);
  assert.ok(steps.length > 12);
});

const real = (name) => new Uint8Array(readFileSync(`tests/real/${name}.wasm`));
const skip = !existsSync("tests/real/comet.wasm") && "run `npm run fetch-real` first";
test(august.name, { skip }, async () => {
  const { steps } = await august(stage, real);
  assert.ok(steps.length > 15);
});
