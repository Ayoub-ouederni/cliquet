// @ts-check
/** Installing the contracts of the demo on a network that does not have them. */
import { Address, Contract as Id, Keypair, Operation, xdr } from "@stellar/stellar-sdk";
import { hex, randomBytes, sha256 } from "./cliquet.js";

/** What to install, and whether to deploy it or only to upload its code. */
const PARTS = [
  { name: "cliquet", file: "cliquet", deploy: true },
  { name: "playground", file: "cliquet_playground", deploy: true },
  { name: "vault", file: "demo_vault", deploy: false },
  { name: "fixedVault", file: "demo_vault_fixed", deploy: false },
];

/**
 * The keys are made up on the spot and thrown away: Cliquet has no
 * administrator, so nobody needs them afterwards. Each part has its own
 * account, so that they can go at the same time.
 * @param {import("./network.js").Network} network
 * @param {(file: string) => Uint8Array} artifact
 * @param {string} token the contract of the money the vaults hold
 * @param {number} lifetime in ledgers. A network forgets contracts left alone.
 */
export async function install(network, artifact, token, lifetime) {
  const parts = PARTS.map(async ({ name, file, deploy }) => {
    const wasm = artifact(file);
    const wasmHash = sha256(wasm);
    const key = Keypair.random();
    await network.fund(key.publicKey());
    await network.send(Operation.uploadContractWasm({ wasm }), key);
    const code = new xdr.LedgerKeyContractCode({ hash: wasmHash });
    /** @type {xdr.LedgerKey[]} */
    const keep = [xdr.LedgerKey.contractCode(code)];
    let contract;
    if (deploy) {
      const address = Address.fromString(key.publicKey());
      const create = Operation.createCustomContract({ address, wasmHash, salt: randomBytes(32) });
      contract = (await network.send(create, key)).value;
      keep.push(new Id(contract).getFootprint());
    }
    await network.extend(keep, lifetime, key);
    return [name, { ...(deploy && { contract }), code: hex(wasmHash), bytes: wasm.length }];
  });
  const installed = Object.fromEntries(await Promise.all(parts));
  return { network: network.settings.passphrase, token, ...installed };
}
