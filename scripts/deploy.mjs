// Installs everything the demo needs on the public test network, and writes
// deployments/testnet.json. The keys are made up on the spot and thrown away:
// Cliquet has no administrator, so nobody needs them afterwards.
import { mkdirSync, writeFileSync } from "node:fs";
import { Address, Contract as Id, Keypair, Operation, xdr } from "@stellar/stellar-sdk";
import { hex, randomBytes, sha256 } from "../client/cliquet.js";
import { Network, TESTNET } from "../client/network.js";
import { artifact, xlmContract } from "../client/node.js";

/** 60 days. The network forgets a contract left alone after 7. */
const LIFETIME = 60 * 17_280;

const net = new Network(TESTNET);
const codes = {
  cliquet: artifact("cliquet"),
  playground: artifact("cliquet_playground"),
  vault: artifact("demo_vault"),
  fixedVault: artifact("demo_vault_fixed"),
};

/** Each upload has its own account, so that they can go at the same time. */
const installed = await Promise.all(
  Object.entries(codes).map(async ([name, wasm]) => {
    const key = Keypair.random();
    await net.fund(key.publicKey());
    await net.send(Operation.uploadContractWasm({ wasm }), key);
    const wasmHash = sha256(wasm);
    const keep = [xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }))];
    let contract;
    if (name === "cliquet" || name === "playground") {
      const address = Address.fromString(key.publicKey());
      const create = Operation.createCustomContract({ address, wasmHash, salt: randomBytes(32) });
      contract = (await net.send(create, key)).value;
      keep.push(new Id(contract).getFootprint());
    }
    await net.extend(keep, LIFETIME, key);
    console.log(name, contract ?? hex(wasmHash));
    return [name, { ...(contract && { contract }), code: hex(wasmHash), bytes: wasm.length }];
  }),
);

const { latestLedger } = await net.server.getHealth();
const file = new URL("../deployments/testnet.json", import.meta.url);
const record = {
  network: TESTNET.passphrase,
  deployedAt: new Date().toISOString(),
  aliveUntilLedger: latestLedger + LIFETIME,
  token: xlmContract(TESTNET.passphrase),
  ...Object.fromEntries(installed),
};
mkdirSync(new URL(".", file), { recursive: true });
writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
