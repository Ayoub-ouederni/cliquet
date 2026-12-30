// The client against a public address on a bad day: lost connections, busy
// servers, and nodes that are late.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, Operation } from "@stellar/stellar-sdk";
import { Bank, LENDING_DOORS, units } from "../../client/bank.js";
import { Cliquet } from "../../client/cliquet.js";
import { cap, CLOSE } from "../../client/rules.js";
import { Network } from "../../client/network.js";
import { Watchman } from "../../client/watch.js";
import { artifact, loadEngine } from "../../client/node.js";
import { PRACTICE_PASSPHRASE, preparePractice } from "../../client/practice.js";
import { emergency } from "../../scripts/stories.mjs";
import { listen } from "../../server/index.js";
import { publicNode } from "./public-node.js";

/** Four answers out of eighteen go wrong, after the request was served. */
function badDay(practice) {
  let turn = 0;
  const troubles = { lost: 0, busy: 0, full: 0, late: 0 };
  const server = publicNode(practice, (request, response, answer) => {
    turn += 1;
    if (turn % 18 === 5) {
      troubles.lost += 1;
      request.socket.destroy();
      return true;
    }
    if (turn % 18 === 11) {
      troubles.busy += 1;
      response.writeHead(503).end("busy");
      return true;
    }
    if (turn % 18 === 14 && answer.result) {
      troubles.full += 1;
      delete answer.result;
      answer.error = { code: -32004, message: "preflight queue full; retry later" };
    }
    if (turn % 18 === 17 && answer.result) {
      troubles.late += 1;
      answer.result.latestLedger -= 1;
    }
    return false;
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

test("too much for one transaction is refused in words, before it is sent", async () => {
  const { network, deployed } = await preparePractice(artifact);
  const cliquet = new Cliquet(network, deployed.cliquet.contract, artifact("cliquet"));
  const engine = await loadEngine();
  const me = Keypair.random();
  await network.fund(me.publicKey());
  let code = padded(artifact("demo_vault"), 129_000);
  await network.send(Operation.uploadContractWasm({ wasm: code }), me);
  const { value: tag } = await cliquet.open(me, "large", code, {
    guardians: [me.publicKey()],
    signers: [me.publicKey()],
    threshold: 1,
    delay: 0n,
    protected: ["withdraw"],
    keep_alive: 120_960,
  });
  // Every patch makes the code and the list of guards longer.
  const patches = async () => {
    for (let number = 0; ; number++) {
      const rule = cap(500n);
      await cliquet.emergency(me, tag, code, LENDING_DOORS, rule);
      code = engine.patch(code, LENDING_DOORS, rule, number);
    }
  };
  await assert.rejects(patches(), {
    name: "Refused",
    message: /^This writes 132,\d{3} bytes, and one transaction can write 132,096\.$/,
  });
  assert.equal((await cliquet.read("fleet", { tag })).guards.length, 3);
});

/** Makes a module larger with a section the network ignores. */
function padded(code, size) {
  const content = size - code.length - 4;
  const length = [(content & 0x7f) | 0x80, ((content >> 7) & 0x7f) | 0x80, content >> 14];
  const bytes = new Uint8Array(size);
  bytes.set(code);
  bytes.set([0, ...length, 1, "z".charCodeAt(0)], code.length);
  return bytes;
}

test("a call that crosses a patch on its way is prepared again", async () => {
  const { network, deployed } = await preparePractice(artifact);
  const names = ["cliquet", "cliquet_playground", "demo_vault"];
  const wasm = Object.fromEntries(names.map((name) => [name, artifact(name)]));
  const { bank } = await Bank.create(network, deployed, wasm);
  const { server } = network;
  const send = server.sendTransaction.bind(server);
  let sent = 0;
  /** The next call is on its way when the guardian patches the fleet. */
  const patchFirst = (rule) => {
    sent = 0;
    server.sendTransaction = async (tx) => {
      server.sendTransaction = (tx) => ((sent += 1), send(tx));
      await bank.emergency(await bank.liveCode(), LENDING_DOORS, rule);
      return server.sendTransaction(tx);
    };
  };
  patchFirst(cap(units(500)));
  const receipt = await bank.steal(0, units(400));
  assert.match(receipt.overtaken, /^[0-9a-f]{64}$/, "the first try is not hidden");
  assert.equal(sent, 3, "the patch, the call, and the call again");
  const { vaults } = await bank.look();
  assert.equal(vaults[0].balance, units(2_100), "it counted once");
  assert.equal(vaults[0].left, units(100));

  patchFirst(CLOSE);
  await assert.rejects(bank.steal(1, units(400)), { message: "DoorClosed" });
});

test("a bot that sees nothing for a while says so", async () => {
  let clear = false;
  const signal = { drop: 0.1, read: async () => (clear ? [{ vault: "C", value: 1 }] : null) };
  const orders = { tag: "", vaults: ["C"], signals: [signal], window: 300, doors: [], rule: CLOSE };
  const bot = new Watchman(/** @type {any} */ ({}), Keypair.random(), orders);
  const looks = async (times) => {
    let complaints = 0;
    for (let i = 0; i < times; i++) await bot.look().catch(() => (complaints += 1));
    return complaints;
  };
  assert.equal(await looks(9), 0);
  assert.equal(await looks(11), 2, "after 10 looks, and after 20");
  clear = true;
  assert.equal(await looks(1), 0);
  clear = false;
  assert.equal(await looks(9), 0, "it counts from the last look that told something");
});

test("the practice network gives the events of the ledgers asked for, and no others", async () => {
  const { network, deployed } = await preparePractice(artifact);
  await emergency({ net: network, deployed, log: () => {}, delay: 2 });
  const filters = [{ type: "contract", contractIds: [deployed.cliquet.contract] }];
  const ledgers = async (startLedger, endLedger) => {
    const { events } = await network.server.getEvents({ startLedger, endLedger, filters });
    return events.map(({ ledger }) => ledger);
  };
  const { oldestLedger } = await network.server.getHealth();
  const all = await ledgers(oldestLedger);
  assert.ok(new Set(all).size > 2);
  const [from, to] = [all[1], all.at(-1)];
  // The last one is not included.
  assert.deepEqual(
    await ledgers(from, to),
    all.filter((ledger) => ledger >= from && ledger < to),
  );
});
