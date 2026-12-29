// The claims of the README, as stories that play out on a network. They run on
// the public test network to produce evidence, and on the practice network as
// tests. A story stops at the first surprise.
import { Address, Asset, Keypair, nativeToScVal, Operation } from "@stellar/stellar-sdk";
import { Bank, LENDING_DOORS, units, WITHDRAW_DOOR } from "../client/bank.js";
import { Cliquet, Contract, hex, randomBytes, sha256 } from "../client/cliquet.js";
import { cap, CLOSE } from "../client/rules.js";
import { Refused, sleep } from "../client/network.js";
import { artifact, loadEngine } from "../client/node.js";
import { Watchman } from "../client/watch.js";

/**
 * @typedef {object} Stage
 * @property {import("../client/network.js").Network} net
 * @property {any} deployed
 * @property {(line: string) => void} log
 * @property {number} delay in seconds, for the governance story
 */

const wasm = {
  cliquet: artifact("cliquet"),
  cliquet_playground: artifact("cliquet_playground"),
  demo_vault: artifact("demo_vault"),
  demo_vault_fixed: artifact("demo_vault_fixed"),
};
const engine = await loadEngine();

/** What happened, in order, for one story. */
class Story {
  /** @param {string} title @param {(line: string) => void} log */
  constructor(title, log) {
    this.title = title;
    this.log = log;
    /** @type {{ what: string, result: string, tx?: string, ledger?: number, feeXlm?: number }[]} */
    this.steps = [];
  }

  /** A call that must go through. @param {string} what @param {Promise<import("../client/network.js").Receipt>} promise */
  async ok(what, promise) {
    const { hash, ledger, fee, value } = await promise;
    this.#add({ what, result: "ok", tx: hash, ledger, feeXlm: Number(fee) / 1e7 });
    return value;
  }

  /**
   * A call that must be refused with this very error, then recorded.
   * @param {string} what @param {string} error @param {Contract} contract @param {string} fn
   * @param {object} args @param {Keypair} key @param {[string, object][]} views
   */
  async refused(what, error, contract, fn, args, key, views) {
    const answer = await contract.send(fn, args, key).then(
      () => "accepted",
      (e) => {
        if (e instanceof Refused) return e;
        throw e;
      },
    );
    if (answer.message !== error)
      throw new Error(`${what}: expected ${error}, got ${answer.message ?? answer}`);
    const { hash, code } = await contract.record(fn, args, key, views);
    if (code !== answer.code)
      throw new Error(`${what}: the ledger says ${code}, not ${answer.code} (${hash})`);
    this.#add({ what, result: error, tx: hash });
  }

  /** @param {string} what @param {boolean} truth */
  check(what, truth) {
    if (!truth) throw new Error(`Not true: ${what}`);
    this.#add({ what, result: "checked" });
  }

  /** @param {Story["steps"][0]} step */
  #add(step) {
    this.steps.push(step);
    this.log(`${this.title} | ${step.what} -> ${step.result} ${step.tx ?? ""}`);
  }
}

/** @param {Uint8Array} a @param {Uint8Array} b */
const same = (a, b) => hex(a) === hex(b);
/** @param {string} tag @returns {[string, object]} */
const fleetView = (tag) => ["fleet", { tag }];
/** @param {{ publicKey(): string }} who @returns {[string, object]} */
const debtView = (who) => ["debt_of", { who: who.publicKey() }];

/** @param {Stage} stage */
export async function emergency({ net, deployed, log }) {
  const story = new Story("An emergency on three vaults", log);
  const { bank, receipt } = await Bank.create(net, deployed, wasm);
  const { cliquet } = bank;
  const { guardian, thief } = bank.people;
  const borrow = (amount) => ({ borrower: thief.publicKey(), amount: units(amount) });
  const debt = [debtView(thief)];
  await story.ok("One fleet of three vaults opens, 2,500 XLM in each", receipt);
  await story.ok("The thief borrows 800 XLM with no deposit", bank.steal(0, units(800)));

  const before = await bank.liveCode();
  const rule = cap(units(500));
  const predicted = engine.patch(before, LENDING_DOORS, rule, 0);
  const hash = await story.ok(
    "The guardian caps both lending doors at 500 XLM in total, for all vaults",
    bank.emergency(before, LENDING_DOORS, rule),
  );
  const codes = await Promise.all(bank.vaults.map((v) => net.codeOf(v.id)));
  story.check(
    "All three vaults now run the exact bytes predicted before sending",
    codes.every((code) => same(code, predicted)) && same(hash, sha256(predicted)),
  );

  // The thief, a customer and a guardian who turned bad, all at once.
  const again = async () => {
    await story.ok("The thief takes 300 XLM, under the cap", bank.steal(1, units(300)));
    await story.refused(
      "Another 300 XLM from the same vault",
      "CapReached",
      bank.vaults[1],
      "borrow",
      borrow(300),
      thief,
      debt,
    );
    await story.refused(
      "The same through the other door, borrow_to",
      "CapReached",
      bank.vaults[1],
      "borrow_to",
      { ...borrow(300), to: thief.publicKey() },
      thief,
      debt,
    );
  };
  const live = predicted;
  const evil = live.slice();
  evil[evil.length - 1] ^= 1;
  const attempts = [
    ["The guardian closes withdrawals", "ProtectedFunction", live, [WITHDRAW_DOOR]],
    ["The guardian supplies code changed by one bit", "WrongCode", evil, LENDING_DOORS],
    ["The guardian replays the code from before the patch", "WrongCode", before, LENDING_DOORS],
  ];
  const misbehave = async () => {
    const views = [fleetView(bank.tag), ["live_code", { tag: bank.tag }]];
    for (const [what, error, code, doors] of attempts) {
      const args = {
        tag: bank.tag,
        guardian: guardian.publicKey(),
        code,
        doors,
        rule: CLOSE,
        witness: undefined,
      };
      await story.refused(what, error, cliquet, "emergency", args, guardian, views);
    }
    const lift = {
      tag: bank.tag,
      signer: guardian.publicKey(),
      action: { tag: "Lift", values: [0] },
    };
    await story.refused(
      "The guardian asks to lift the patch",
      "NotSigner",
      cliquet,
      "propose",
      lift,
      guardian,
      views,
    );
  };
  await Promise.all([
    again(),
    misbehave(),
    story.ok(
      "A customer withdraws all 2,500 XLM from the third vault",
      bank.withdraw(2, units(2_500)),
    ),
  ]);
  await story.ok(
    "The guardian may add a second patch with a higher cap",
    bank.emergency(live, LENDING_DOORS, cap(units(9_000))),
  );
  await story.refused(
    "But the first cap still holds",
    "CapReached",
    bank.vaults[1],
    "borrow",
    borrow(300),
    thief,
    debt,
  );
  return story;
}

/** @param {Stage} stage */
export async function governance({ net, deployed, log, delay }) {
  const story = new Story("The morning after: the real fix", log);
  const { bank } = await Bank.create(net, deployed, wasm, { delay: BigInt(delay), vaults: 2 });
  const { cliquet } = bank;
  const { owner, partner, thief } = bank.people;
  const { tag } = bank;
  const views = (id) => [fleetView(tag), ["proposal", { tag, id }]];
  const step = (id) => ({ tag, signer: owner.publicKey(), id, witness: bank.vaults[0].id });
  await story.ok(
    "The guardian closes both lending doors",
    bank.emergency(await bank.liveCode(), LENDING_DOORS, CLOSE),
  );
  await story.refused(
    "The thief borrows 1 XLM",
    "DoorClosed",
    bank.vaults[0],
    "borrow",
    { borrower: thief.publicKey(), amount: units(1) },
    thief,
    [debtView(thief)],
  );
  const fix = sha256(wasm.demo_vault_fixed);
  const id = await story.ok(
    "One signer proposes the repaired code",
    cliquet.propose(owner, tag, { tag: "Replace", values: [fix] }),
  );
  await story.refused(
    "They try to install it alone",
    "NotEnoughApprovals",
    cliquet,
    "execute",
    step(id),
    owner,
    views(id),
  );
  await story.ok(
    "The second signer approves, which starts the delay",
    cliquet.approve(partner, tag, id),
  );
  await story.refused(
    "They try before the delay is over",
    "TooEarly",
    cliquet,
    "execute",
    step(id),
    owner,
    views(id),
  );
  await sleep(1000 * (delay + 2));
  await story.ok(
    "After the delay, the repaired code is installed",
    cliquet.execute(owner, tag, id, bank.vaults[0].id),
  );
  const codes = await Promise.all(bank.vaults.map((v) => net.codeOf(v.id)));
  story.check(
    "Both vaults run the repaired code, with no guard left",
    codes.every((c) => same(c, wasm.demo_vault_fixed)),
  );
  await story.refused(
    "The thief is now stopped by the vault itself",
    "DepositBacksDebt",
    bank.vaults[0],
    "borrow",
    { borrower: thief.publicKey(), amount: units(1) },
    thief,
    [debtView(thief), ["deposit_of", { who: thief.publicKey() }]],
  );
  return story;
}

/** @param {Stage} stage */
export async function adoption({ net, deployed, log }) {
  const story = new Story("Adopting Cliquet in the middle of an attack", log);
  const { bank } = await Bank.create(net, deployed, wasm, { vaults: 1, deposit: units(100) });
  const { cliquet } = bank;
  const { owner, thief } = bank.people;
  const create = Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()),
    wasmHash: sha256(wasm.demo_vault),
    constructorArgs: [owner.publicKey(), deployed.token].map((a) =>
      Address.fromString(a).toScVal(),
    ),
    salt: randomBytes(32),
  });
  const id = await story.ok(
    "A vault that has never heard of Cliquet is deployed",
    net.send(create, owner),
  );
  const vault = new Contract(net, id, wasm.demo_vault);
  await story.ok(
    "A customer deposits 3,000 XLM",
    vault.send("deposit", { from: owner.publicKey(), amount: units(3_000) }, owner),
  );
  const steal = (amount) => ({ borrower: thief.publicKey(), amount: units(amount) });
  await story.ok("The thief borrows 700 XLM", vault.send("borrow", steal(700), thief));
  await story.ok(
    "The team caps lending at 200 XLM in its fleet",
    bank.emergency(await bank.liveCode(), LENDING_DOORS, cap(units(200))),
  );
  await story.ok(
    "The vault joins the fleet through its own upgrade function",
    cliquet.adopt(owner, bank.tag, id, "upgrade"),
  );
  await story.refused(
    "The thief borrows 700 XLM again",
    "CapReached",
    vault,
    "borrow",
    steal(700),
    thief,
    [debtView(thief)],
  );
  await story.ok(
    "The customer withdraws all that is left, 2,300 XLM",
    vault.send("withdraw", { to: owner.publicKey(), amount: units(2_300) }, owner),
  );
  return story;
}

/**
 * A bot holds the guardian's key, and a thief comes when everyone sleeps.
 * @param {Stage & { pace?: number, every?: number }} stage milliseconds between two
 *   thefts, and between two looks of the bot
 */
export async function watchman({ net, deployed, log, pace = 0, every = 1000 }) {
  const story = new Story("A bot on guard, and nobody else awake", log);
  const { bank } = await Bank.create(net, deployed, wasm);
  const { cliquet, tag } = bank;
  const { guardian, thief } = bank.people;
  const orders = {
    tag,
    vaults: bank.vaults.map((v) => v.id),
    token: deployed.token,
    drop: 0.1,
    window: 300,
    doors: LENDING_DOORS,
    rule: CLOSE,
  };
  const bot = new Watchman(cliquet, guardian, orders);
  await bot.rehearse();
  const troubles = [];
  const watch = new AbortController();
  const patched = new Promise((resolve) => {
    const onPatch = (_alarm, receipt) => resolve(receipt);
    bot.run({ signal: watch.signal, every, onPatch, onTrouble: (e) => troubles.push(e) });
  });
  try {
    // The thief takes 400 XLM from one vault after the other, as fast as the network goes.
    const thefts = [];
    const loot = { borrower: thief.publicKey(), amount: units(400) };
    let refusal = null;
    while (!refusal && thefts.length < 18) {
      try {
        thefts.push(await bank.steal(thefts.length % 3, loot.amount));
        await sleep(pace);
      } catch (e) {
        if (!(e instanceof Refused)) throw e;
        refusal = e;
      }
    }
    const patience = new Promise((resolve) => setTimeout(resolve, 60_000).unref());
    const receipt = await Promise.race([patched, patience]);
    if (!receipt) throw new Error(`The bot did nothing. ${troubles.join(" ")}`);
    const [first] = thefts;
    await story.ok("The thief borrows 400 XLM with no deposit", Promise.resolve(first));
    const ledgers = receipt.ledger - first.ledger;
    const seconds = receipt.closedAt - first.closedAt;
    await story.ok(
      `The bot closes both lending doors on its own, ${ledgers === 1 ? "in the next ledger" : `${ledgers} ledgers later`}, after ${seconds} ${seconds === 1 ? "second" : "seconds"}`,
      Promise.resolve(receipt),
    );
    const { vaults } = await bank.look();
    const left = vaults.reduce((sum, { balance }) => sum + balance, 0n);
    story.check(
      `The thief got ${count(400 * thefts.length)} XLM out of 7,500, and the rest is still there`,
      left === units(7_500 - 400 * thefts.length),
    );
    await story.refused(
      "The thief tries again",
      "DoorClosed",
      bank.vaults[2],
      "borrow",
      loot,
      thief,
      [debtView(thief)],
    );
    const rest = vaults[2].balance;
    await story.ok(
      `A customer withdraws ${count(Number(rest / units(1)))} XLM from the third vault`,
      bank.withdraw(2, rest),
    );
    await sleep(3 * every);
    const { guards } = await cliquet.read("fleet", { tag });
    story.check("The bot sees that money leave too, and adds nothing", guards.length === 1);
    return Object.assign(story, { reaction: { ledgers, seconds, thefts: thefts.length } });
  } finally {
    watch.abort();
  }
}

/** @param {number} n */
const count = (n) => n.toLocaleString("en-US");

/**
 * Circle's published bridge code, on our own copy with our own worthless token.
 * @param {Stage} stage @param {(name: string) => Uint8Array} real code from `tests/real`
 */
export async function circle({ net, deployed, log }, real) {
  const story = new Story("The code of Circle's bridge, on our own copy", log);
  const cliquet = new Cliquet(net, deployed.cliquet.contract, wasm.cliquet);
  const [team, user] = [Keypair.random(), Keypair.random()];
  await Promise.all([team, user].map((k) => net.fund(k.publicKey())));
  const code = real("cctp_minter");
  const deploy = async (name, params) => {
    const wasmBytes = real(name);
    const like = new Contract(net, deployed.cliquet.contract, wasmBytes);
    const operation = Operation.createCustomContract({
      address: Address.fromString(team.publicKey()),
      wasmHash: sha256(wasmBytes),
      constructorArgs: like.spec.funcArgsToScVals("__constructor", { params }),
      salt: randomBytes(32),
    });
    return (await net.send(operation, team)).value;
  };
  const me = team.publicKey();
  const roles = { admin: me, owner: me, pauser: me, rescuer: me };
  const asset = new Asset("TESTUSD", me);
  const usd = asset.contractId(net.settings.passphrase);
  const [transmitter] = await Promise.all([
    deploy("cctp_transmitter", {
      ...roles,
      attester_manager: me,
      attesters: [new Uint8Array(20).fill(7)],
      local_domain: 27,
      max_message_body_size: 8192,
      signature_threshold: 1,
      version: 1,
    }),
    net.sendClassic(
      [
        Operation.changeTrust({ asset }),
        Operation.payment({ source: me, destination: user.publicKey(), asset, amount: "10000" }),
      ],
      user,
      [team],
    ),
  ]);
  await net.send(Operation.createStellarAssetContract({ asset }), team);
  const id = await deploy("cctp_minter", {
    ...roles,
    denylister: me,
    fee_recipient: me,
    message_body_version: 1,
    message_transmitter: transmitter,
    min_fee_controller: me,
    remote_domains: [0],
    remote_token_messengers: [new Uint8Array(32).fill(9)],
    token_controller: me,
  });
  const bridge = new Contract(net, id, code);
  await bridge.send(
    "set_token_decimal_config",
    { local_token: usd, local_decimals: 7, canonical_decimals: 6 },
    team,
  );
  await bridge.send(
    "set_max_burn_amount_per_message",
    { local_token: usd, burn_limit_per_message: units(5_000) },
    team,
  );
  const token = (fn, args) =>
    Operation.invokeContractFunction({ contract: usd, function: fn, args });
  const { sequence } = await net.server.getLatestLedger();
  await net.send(
    token("approve", [
      nativeToScVal(user.publicKey(), { type: "address" }),
      nativeToScVal(id, { type: "address" }),
      nativeToScVal(units(10_000), { type: "i128" }),
      nativeToScVal(sequence + 10_000, { type: "u32" }),
    ]),
    user,
  );
  const burn = (amount) => ({
    caller: user.publicKey(),
    amount: units(amount),
    destination_domain: 0,
    mint_recipient: new Uint8Array(32).fill(1),
    burn_token: usd,
    destination_caller: new Uint8Array(32),
    max_fee: 0n,
    min_finality_threshold: 2000,
  });
  await story.ok(
    "The bridge sends 100 test dollars",
    bridge.send("deposit_for_burn", burn(100), user),
  );
  const config = {
    guardians: [me],
    signers: [me],
    threshold: 1,
    delay: 0n,
    protected: ["handle_recv_finalized_message"],
    keep_alive: 17_280 * 8,
  };
  const tag = await story.ok(
    "Its team opens a fleet for its 89,634 bytes of code",
    cliquet.open(team, "bridge", code, config),
  );
  await story.ok(
    "The bridge joins, through Circle's own upgrade function",
    cliquet.adopt(team, tag, id, "upgrade", [Address.fromString(me).toScVal()]),
  );
  story.check("It still runs the same bytes", same(await net.codeOf(id), code));
  const doors = ["deposit_for_burn", "deposit_for_burn_with_hook"].map((f) => ({
    function: f,
    arg: 1,
  }));
  await story.ok(
    "An emergency caps what leaves at 1,000",
    cliquet.emergency(team, tag, code, doors, cap(units(1_000)), id),
  );
  await story.ok("600 leave", bridge.send("deposit_for_burn", burn(600), user));
  await story.refused("600 more", "CapReached", bridge, "deposit_for_burn", burn(600), user, [
    ["get_admin", {}],
  ]);
  return story;
}
