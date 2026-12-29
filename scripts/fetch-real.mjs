// Downloads the public testnet contracts the tests run on, by code hash.
// Their licences differ, so they are not in this repository.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hash, rpc } from "@stellar/stellar-sdk";
import { TESTNET } from "../client/network.js";

const dir = new URL("../tests/real/", import.meta.url);
const contracts = JSON.parse(readFileSync(new URL("contracts.json", dir), "utf8"));
const server = new rpc.Server(TESTNET.rpcUrl);
const matches = (bytes, sha256) => Buffer.from(hash(bytes)).toString("hex") === sha256;

await Promise.all(
  contracts.map(async ({ name, sha256 }) => {
    const file = new URL(`${name}.wasm`, dir);
    if (existsSync(file) && matches(readFileSync(file), sha256)) return;
    const code = Buffer.from(await server.getContractWasmByHash(sha256, "hex"));
    if (!matches(code, sha256)) throw new Error(`${name}: not the code we asked for`);
    writeFileSync(file, code);
    console.log(`${name}: ${code.length} bytes`);
  }),
);
console.log(`${contracts.length} contracts in tests/real, all hashes match`);
