// Every claim of the README, played on the practice network: the real Stellar
// engine, in this process, without internet.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import { artifact } from "../../client/node.js";
import { preparePractice } from "../../client/practice.js";
import { adoption, emergency, governance } from "../../scripts/stories.mjs";

let stage;

before(async () => {
  const { network, deployed } = await preparePractice(artifact);
  stage = { net: network, deployed, log: () => {}, delay: 2 };
});

for (const story of [emergency, governance, adoption]) {
  test(story.name, async () => {
    const { steps } = await story(stage);
    assert.ok(steps.length > 5);
  });
}
