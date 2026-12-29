// @ts-check
/** What the command line, the server and the scripts share. */
import { readFileSync } from "node:fs";
import { Asset } from "@stellar/stellar-sdk";
import { Engine } from "./engine.js";

const ROOT = new URL("../", import.meta.url);

/** A compiled file. @param {string} name such as `cliquet` */
export function artifact(name) {
  return new Uint8Array(readFileSync(new URL(`artifacts/${name}.wasm`, ROOT)));
}

/** Where everything lives on a network. @param {string} network */
export function deployment(network) {
  return JSON.parse(readFileSync(new URL(`deployments/${network}.json`, ROOT), "utf8"));
}

export function loadEngine() {
  return Engine.load(artifact("patch_engine"));
}

/** The contract address of XLM, the network's own money. @param {string} passphrase */
export function xlmContract(passphrase) {
  return Asset.native().contractId(passphrase);
}
