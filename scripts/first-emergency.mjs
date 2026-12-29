// The first emergency on the public test network, step by step.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Address, Asset, Keypair, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import { Network, TESTNET, Refused } from "../client/network.js";
import { Cliquet, Contract, cap, hex, sha256 } from "../client/cliquet.js";

const net = new Network(TESTNET);
const secret = execFileSync("stellar", ["keys", "secret", "cliquet-deployer"], { stdio: ["ignore", "pipe", "ignore"] });
const me = Keypair.fromSecret(secret.toString().trim());
const wasm = (n) => new Uint8Array(readFileSync(new URL(`../artifacts/${n}.wasm`, import.meta.url)));
const [cliquetWasm, vaultWasm] = [wasm("cliquet"), wasm("demo_vault")];
const xlm = Asset.native().contractId(TESTNET.passphrase);
const XLM = 10_000_000n;
const step = async (label, promise) => {
  try {
    const r = await promise;
    console.log("ok     ", label, net.link("tx", r.hash), "ledger", r.ledger, "fee", Number(r.fee) / 1e7, "XLM");
    return r;
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.log("REFUSED", label, "->", e.message);
  }
};
const salt = () => crypto.getRandomValues(new Uint8Array(32));

for (const code of [cliquetWasm, vaultWasm]) await step("upload", net.send(Operation.uploadContractWasm({ wasm: code }), me));
const made = await step("deploy cliquet", net.send(Operation.createCustomContract({ address: Address.fromString(me.publicKey()), wasmHash: sha256(cliquetWasm), salt: salt() }), me));
const cliquet = new Cliquet(net, made.value, cliquetWasm);
console.log("cliquet", cliquet.id);
const [guardian, thief] = [Keypair.random(), Keypair.random()];
await step("accounts", net.sendClassic([guardian, thief].map((k) => Operation.createAccount({ destination: k.publicKey(), startingBalance: "100" })), me));
const opened = await step("open", cliquet.open(me, "first-" + Date.now().toString(36), vaultWasm, {
  guardians: [guardian.publicKey()], signers: [me.publicKey()], threshold: 1, delay: 60n, protected: ["withdraw", "repay"], keep_alive: 500_000,
}));
const tag = opened.value;
console.log("tag", tag);
const vaults = [];
const ctor = [Address.fromString(me.publicKey()).toScVal(), Address.fromString(xlm).toScVal()];
for (let i = 0; i < 3; i++) {
  const r = await step(`vault ${i + 1}`, net.send(cliquet.deployMember(me.publicKey(), tag, ctor, salt()), me));
  vaults.push(new Contract(net, r.value, vaultWasm));
  await step("  deposit 500", vaults[i].send("deposit", { from: me.publicKey(), amount: 500n * XLM }, me));
}
const borrow = (v, n) => vaults[v].send("borrow", { borrower: thief.publicKey(), amount: n * XLM }, thief);
await step("thief borrows 300 from vault 1, no deposit", borrow(0, 300n));
const doors = [{ function: "borrow", amount_arg: 1 }, { function: "borrow_to", amount_arg: 2 }];
const live = new Uint8Array(await net.server.getContractWasmByContractId(vaults[0].id));
console.log("live code", hex(sha256(live)), live.length, "bytes");
const urgent = await step("EMERGENCY cap 50 in total", cliquet.emergency(guardian, tag, live, doors, cap(50n * XLM), vaults[0].id));
console.log("patched code", hex(urgent.value));
for (const i of [0, 1, 2]) {
  await step(`thief borrows 60 from vault ${i + 1}`, borrow(i, 60n));
  const after = new Uint8Array(await net.server.getContractWasmByContractId(vaults[i].id));
  console.log("  vault runs", hex(sha256(after)), after.length, "bytes");
}
await step("thief borrows 40 from vault 2", borrow(1, 40n));
await step("thief borrows 40 more from vault 2", borrow(1, 40n));
await step("depositor withdraws 500 from vault 3", vaults[2].send("withdraw", { to: me.publicKey(), amount: 500n * XLM }, me));
await step("guardian closes withdraw", cliquet.emergency(guardian, tag, new Uint8Array(await net.server.getContractWasmByContractId(vaults[0].id)), [{ function: "withdraw", amount_arg: 1 }], { tag: "Close" }, vaults[0].id));
await step("guardian replays the old code", cliquet.emergency(guardian, tag, live, doors, cap(400n * XLM), vaults[0].id));
