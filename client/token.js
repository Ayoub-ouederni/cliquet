// @ts-check
import { Address, nativeToScVal, Operation, scValToNative, xdr } from "@stellar/stellar-sdk";

/** Where Stellar's own token contract keeps what a contract owns. @param {string} token @param {string} owner */
export function balanceKey(token, owner) {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(token).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(owner).toScVal()]),
      durability: xdr.ContractDataDurability.persistent,
    }),
  );
}

/**
 * What contracts own, in one request. Tokens that keep their books in another
 * way are asked one owner at a time.
 * @param {import("./network.js").Network} network @param {string} token @param {string[]} owners
 * @returns {Promise<bigint[]>}
 */
export async function balances(network, token, owners) {
  const keys = owners.map((owner) => balanceKey(token, owner));
  const { entries } = await network.server.getLedgerEntries(...keys);
  const found = new Map(entries.map(({ key, val }) => [key.toXdr("base64"), val]));
  return Promise.all(
    keys.map(async (key, i) => {
      const entry = /** @type {any} */ (found.get(key.toXdr("base64")));
      const amount = entry && scValToNative(entry.contractData.val).amount;
      if (typeof amount === "bigint") return amount;
      const args = [nativeToScVal(owners[i], { type: "address" })];
      const ask = Operation.invokeContractFunction({ contract: token, function: "balance", args });
      const answer = await network.simulate(ask);
      return BigInt(scValToNative(/** @type {any} */ (answer.result).retval));
    }),
  );
}
