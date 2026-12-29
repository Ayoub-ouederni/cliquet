// Every claim of the README, played on the practice network: the real Stellar
// engine, in this process, without internet.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { preparePractice } from "../../server/practice.js";
import { DemoServer } from "../../server/index.js";
import { adoption, emergency, governance } from "../../scripts/stories.mjs";

const server = new DemoServer();
let stage;

before(async () => {
  const { network, deployed } = await preparePractice(await server.listen(0));
  stage = { net: network, deployed, log: () => {}, delay: 2 };
});
after(() => server.close());

for (const story of [emergency, governance, adoption]) {
  test(story.name, async () => {
    const { steps } = await story(stage);
    assert.ok(steps.length > 5);
  });
}
