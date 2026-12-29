// @ts-check
/** Preparing the practice network: the same contracts as on the public one. */
import { Asset, Keypair, Operation } from "@stellar/stellar-sdk";
import { install } from "../client/install.js";
import { Network } from "../client/network.js";
import { artifact, xlmContract } from "../client/node.js";
import { LOCAL_PASSPHRASE } from "./local.js";

/** @param {string} address of the demo server @returns {import("../client/network.js").NetworkSettings} */
export function practiceSettings(address) {
  return {
    name: "practice",
    passphrase: LOCAL_PASSPHRASE,
    rpcUrl: `${address}/practice/rpc`,
    friendbotUrl: `${address}/practice/friendbot`,
  };
}

/** @param {string} address of the demo server */
export async function preparePractice(address) {
  const network = new Network(practiceSettings(address));
  const banker = Keypair.random();
  await network.fund(banker.publicKey());
  await network.send(Operation.createStellarAssetContract({ asset: Asset.native() }), banker);
  const deployed = await install(network, artifact, xlmContract(LOCAL_PASSPHRASE), 1_000_000);
  return { network, deployed };
}
