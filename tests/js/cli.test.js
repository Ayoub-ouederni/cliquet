// The command line, run as a team would, against a node on this computer.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Address, Operation } from "@stellar/stellar-sdk";
import { Bank, units } from "../../client/bank.js";
import { randomBytes, sha256 } from "../../client/cliquet.js";
import { artifact } from "../../client/node.js";
import { PRACTICE_PASSPHRASE, preparePractice } from "../../client/practice.js";
import { openPools, rob, SWAP_DOORS } from "../../scripts/stories.mjs";
import { listen } from "../../server/index.js";
import { publicNode } from "./public-node.js";

const CLI = "bin/cliquet.js";
const VAULT = "artifacts/demo_vault.wasm";
const wasm = Object.fromEntries(
  ["cliquet", "cliquet_playground", "demo_vault"].map((name) => [name, artifact(name)]),
);

let folder;
let node;
let networkFile;
let bank;

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "cliquet-cli-"));
  const { network, deployed } = await preparePractice(artifact);
  node = publicNode(network);
  networkFile = join(folder, "network.json");
  const settings = {
    rpcUrl: await listen(node, 0),
    passphrase: PRACTICE_PASSPHRASE,
    cliquet: deployed.cliquet.contract,
  };
  await writeFile(networkFile, JSON.stringify(settings));
  bank = await newBank(network, deployed);
  newBank.again = () => newBank(network, deployed);
});
after(async () => {
  node.close();
  await rm(folder, { recursive: true });
});

const newBank = async (network, deployed) =>
  (await Bank.create(network, deployed, wasm, { delay: 0n })).bank;
const environment = (keypair) => ({ ...process.env, CLIQUET_SECRET: keypair?.secret() ?? "" });

/** Runs a command to its end. */
function run(args, keypair) {
  return new Promise((resolve) => {
    const options = { env: environment(keypair) };
    execFile(process.execPath, [CLI, "--network", networkFile, ...args], options, (e, out, err) =>
      resolve({ code: e?.code ?? 0, out, err }),
    );
  });
}
async function result(args, keypair) {
  const { code, out, err } = await run(["--json", ...args], keypair);
  assert.equal(code, 0, `${args.join(" ")}: ${err}`);
  return JSON.parse(out);
}

test("inspect and preview need no key", async () => {
  const { upgrade, functions } = await result(["inspect", VAULT]);
  assert.equal(upgrade, "upgrade");
  const borrow = functions.find((f) => f.function === "borrow(borrower, amount)");
  assert.deepEqual([borrow.close, borrow.cap], [true, "amount"]);

  const { out } = await run(["preview", VAULT, "borrow", "--cap", "500"]);
  assert.match(out, /borrow capped at 500 in total: \d+ bytes more/);
  assert.match(out, /error 9003, CapReached/);
  assert.match(out, /Still open, with the same arguments: .*borrow_to/);
  const daily = await run(["preview", VAULT, "borrow", "--cap", "500", "--per", "1d"]);
  assert.match(daily.out, /borrow capped at 500 per day: \d+ bytes more/);
});

test("the rules made for contracts written by others", async (t) => {
  const [comet, blend] = ["comet", "blend_pool"].map((name) => `tests/real/${name}.wasm`);
  if (!existsSync(comet)) return t.skip("run `npm run fetch-real` first");
  const swaps = ["swap_exact_amount_in", "swap_exact_amount_out"];
  const inspected = (await result(["inspect", comet])).functions;
  const swap = inspected.find((f) => f.function.startsWith(swaps[0]));
  assert.deepEqual([swap.distinct, swap.per], [["token_in", "token_out"], ["ledgers"]]);
  const both = await run(["preview", comet, ...swaps, "--distinct"]);
  assert.match(both.out, /argument 0 and argument 2 are the same: \d+ bytes more/);
  assert.match(both.out, /error 9004, SameArgument/);
  // The same thing, said in full.
  const named = swaps.map((name) => `${name}:token_in:token_out`);
  const [short, long] = await Promise.all(
    [swaps, named].map((doors) => result(["preview", comet, ...doors, "--distinct"])),
  );
  assert.equal(short.after, long.after);

  const loans = ["preview", blend, "submit", "--without", "request_type=4"];
  assert.match((await run(loans)).out, /submit refused when an item has request_type = 4/);
});

test("an emergency, from the first patch to the repair", async () => {
  const { tag, people, vaults } = bank;
  const { owner, partner, guardian } = people;
  const vault = vaults[0].id;

  // A preview of the fleet's next patch gives the hash to come, whatever its number.
  const preview = async (...args) => (await result(["preview", tag, ...args])).after;
  const first = await preview("borrow", "borrow_to", "--cap", "5_000");
  const capped = await result(["cap", tag, "5_000", "borrow", "borrow_to"], guardian);
  assert.equal(capped.code, first);
  const closed = await result(["close", tag, "borrow", "--vault", vault], guardian);
  assert.deepEqual([capped.guard, closed.guard], [0, 1]);
  const { guards } = await result(["status", tag]);
  assert.deepEqual(
    guards.map((g) => g.rule.tag),
    ["Cap", "Close"],
  );
  const rebuilt = await result(["verify", tag]);
  assert.deepEqual([rebuilt.guards, rebuilt.live], [2, closed.code]);
  const seen = await result(["compare", VAULT, vault]);
  assert.deepEqual([seen.guards.length, seen.surprises], [3, []]);

  const { proposal } = await result(["propose", tag, "lift", "0"], owner);
  await result(["approve", tag, String(proposal)], partner);
  await result(["execute", tag, String(proposal), "--vault", vault], owner);
  assert.equal((await result(["status", tag])).guards.length, 0);
  const later = await preview("deposit", "--cap", "9_000");
  const { guard, code } = await result(["cap", tag, "9_000", "deposit"], guardian);
  assert.deepEqual([guard, code], [2, later]);
  const daily = await preview("deposit", "--cap", "8_000", "--per", "12h");
  const last = await result(["cap", tag, "8_000", "deposit", "--per", "12h"], guardian);
  assert.deepEqual([last.guard, last.code], [3, daily]);
  assert.equal((await result(["verify", tag])).guards, 2);
});

test("a refusal is named, and a mistake is explained", async () => {
  const { tag, people } = bank;
  const wrong = [
    [["close", tag, "withdraw"], people.guardian, /Refused: ProtectedFunction/],
    [["close", tag, "borrow"], people.thief, /Refused: NotGuardian/],
    [["close", tag, "borow"], people.guardian, /no function borow.*borrow/],
    [["close", tag, "borrow"], null, /CLIQUET_SECRET/],
    [["cap", tag, "5", "upgrade"], people.guardian, /which argument is the amount/],
    [["status", "nobody"], null, /Refused: UnknownFleet/],
    [["dance"], null, /no command dance/],
    [["cap", tag, "5", "borrow", "--per", "1w"], people.guardian, /1w is not a period/],
    [["cap", tag, "5", "borrow", "--per", "9l"], people.guardian, /never reads that clock/],
    [["distinct", tag, "borrow"], people.guardian, /which two arguments must differ/],
    [["without", tag, "kind=4", "borrow"], people.guardian, /which argument is the list/],
    [["preview", VAULT, "borrow", "--cap", "5", "--distinct"], null, /Choose one rule/],
    [["watch", tag, "borrow", "--vault", "C", "--weight", "80"], people.guardian, /as in C...=80/],
    [["watch", tag, "borrow", "--vault", "C", "--drop", "0"], people.guardian, /between 0 and 1/],
    [["preview", VAULT, "borrow", "--cap", String(2n ** 64n + 5n)], null, /too large/],
  ];
  await Promise.all(
    wrong.map(async ([args, keypair, expected]) => {
      const { code, err } = await run(args, keypair);
      assert.equal(code, 1, args.join(" "));
      assert.match(err, expected);
      if (keypair) assert.ok(!err.includes(keypair.secret()), "the key was printed");
    }),
  );
});

test("open a fleet, and bring in a live contract", async () => {
  const { network, token, people } = bank;
  const { owner, guardian, thief } = people;
  const me = owner.publicKey();
  const deploy = Operation.createCustomContract({
    address: Address.fromString(me),
    wasmHash: sha256(wasm.demo_vault),
    constructorArgs: [me, token].map((a) => Address.fromString(a).toScVal()),
    salt: randomBytes(32),
  });
  const { value: vault } = await network.send(deploy, owner);

  const config = join(folder, "fleet.json");
  const rules = {
    guardians: [guardian.publicKey()],
    signers: [me],
    threshold: 1,
    delay: 60,
    protected: ["withdraw", "repay"],
    keep_alive: 120_960,
  };
  await writeFile(config, JSON.stringify(rules));
  const { fleet } = await result(["open", "mine", VAULT, "--config", config], owner);
  const stranger = await run(["adopt", fleet, vault], thief);
  assert.equal(stranger.code, 1, "only the contract's own admin can bring it in");
  await result(["adopt", fleet, vault], owner);
  await result(["close", fleet, "borrow", "--vault", vault], guardian);
  assert.deepEqual((await result(["compare", VAULT, vault])).guards, ["borrow"]);
});

/** A bot on guard, as a team would start it. */
function startBot(args, guardian) {
  const bot = spawn(process.execPath, [CLI, "--network", networkFile, "watch", ...args], {
    env: environment(guardian),
  });
  let said = "";
  const until = (words) =>
    new Promise((resolve, reject) => {
      const look = () => words.test(said) && resolve(said);
      bot.stdout.on("data", (text) => ((said += text), look()));
      bot.stderr.on("data", (text) => reject(new Error(String(text))));
      look();
    });
  const stop = async () => {
    bot.kill("SIGINT");
    assert.equal(await new Promise((resolve) => bot.once("exit", resolve)), 0);
  };
  return { until, stop };
}

test("the bot patches by itself, and wakes people up", async () => {
  const { tag, people, vaults, cliquet } = await newBank.again().then((b) => ((bank = b), b));
  const messages = [];
  const hook = createServer(async (request, response) => {
    const parts = await Array.fromAsync(request);
    messages.push(JSON.parse(Buffer.concat(parts).toString()).text);
    response.end();
  });
  const webhook = await listen(hook, 0);
  const args = [tag, "borrow", "borrow_to", "--webhook", webhook, "--token", bank.token];
  for (const { id } of vaults) args.push("--vault", id);
  const bot = startBot(args, people.guardian);
  try {
    await bot.until(/On guard/);
    await bank.steal(1, units(400));
    await bot.until(/Patched/);
    const { guards } = await cliquet.read("fleet", { tag });
    assert.equal(guards.length, 1);
    await assert.rejects(bank.steal(2, units(400)), { message: "DoorClosed" });
    await bank.withdraw(2, units(2_500));
    while (messages.length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(messages[0], new RegExp(`${vaults[1].id} went from .* Patched ${tag}`));
  } finally {
    hook.close();
    await bot.stop();
  }
});

test("the bot sees the theft of August 2026", async (t) => {
  if (!existsSync("tests/real/comet.wasm")) return t.skip("run `npm run fetch-real` first");
  const code = new Uint8Array(await readFile("tests/real/comet.wasm"));
  const stage = { net: bank.network, deployed: { cliquet: { contract: bank.cliquet.id } } };
  const { tag, pools, bot: guardian, thief, customer } = await openPools(stage, code);
  const [robbed, sister] = pools.map(({ pool }) => pool);
  const { blnd, usdc } = robbed.tokens;
  const doors = SWAP_DOORS.map((door) => door.function);
  const args = [tag, ...doors, "--distinct", "--vault", robbed.id, "--vault", sister.id];
  args.push("--weight", `${blnd}=80`, "--weight", `${usdc}=20`, "--supply", "get_total_supply");
  const bot = startBot(args, guardian);
  try {
    await bot.until(/On guard/);
    await sister.swap("usdc", "blnd", 100_000_000_000n, customer);
    await rob(robbed, thief);
    const said = await bot.until(/Patched/);
    assert.match(said, new RegExp(`${robbed.id} lost \\d\\.\\d+% of what a share is worth`));
    assert.match(said, /argument 0 and argument 2 are the same/);
    await assert.rejects(rob(robbed, thief), { message: "SameArgument" });
    await assert.rejects(rob(sister, thief), { message: "SameArgument" });
  } finally {
    await bot.stop();
  }
});
