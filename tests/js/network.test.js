// The client against a public address on a bad day: lost connections, busy
// servers, and nodes that are late.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { Network } from "../../client/network.js";
import { artifact } from "../../client/node.js";
import { PRACTICE_PASSPHRASE, preparePractice } from "../../client/practice.js";
import { emergency } from "../../scripts/stories.mjs";
import { listen } from "../../server/index.js";

/** Puts the practice network behind HTTP. One answer out of six goes wrong. */
function badDay(practice) {
  let turn = 0;
  const troubles = { lost: 0, busy: 0, late: 0 };
  const server = createServer(async (request, response) => {
    turn += 1;
    const address = new URL(request.url, "http://localhost").searchParams.get("addr");
    let answer = {};
    if (address) {
      await practice.fund(address).catch(() => response.writeHead(400));
    } else {
      const parts = await Array.fromAsync(request);
      answer = practice.answer(JSON.parse(Buffer.concat(parts).toString()));
    }
    // The request was served, but the answer never arrives as it should.
    if (turn % 18 === 5) {
      troubles.lost += 1;
      request.socket.destroy();
    } else if (turn % 18 === 11) {
      troubles.busy += 1;
      response.writeHead(503).end("busy");
    } else {
      if (turn % 18 === 17 && answer.result) {
        troubles.late += 1;
        answer.result.latestLedger -= 1;
      }
      response.end(JSON.stringify(answer));
    }
  });
  return { server, troubles };
}

test("a bad connection changes nothing to the outcome", async () => {
  const { network: practice, deployed } = await preparePractice(artifact);
  const { server, troubles } = badDay(practice);
  const url = await listen(server, 0);
  try {
    const net = new Network({
      name: "bad day",
      passphrase: PRACTICE_PASSPHRASE,
      rpcUrl: url,
      friendbotUrl: url,
    });
    const { steps } = await emergency({ net, deployed, log: () => {}, delay: 2 });
    assert.ok(steps.length > 5);
    for (const [kind, times] of Object.entries(troubles)) assert.ok(times > 0, kind);
  } finally {
    server.close();
  }
});

test("a network that is gone is said to be gone", async () => {
  const net = new Network({
    name: "gone",
    passphrase: PRACTICE_PASSPHRASE,
    rpcUrl: "http://127.0.0.1:1",
    friendbotUrl: "http://127.0.0.1:1",
  });
  await assert.rejects(net.fund("G"), { message: "The network could not be reached." });
});
