// @ts-check
import { hex, sha256 } from "./cliquet.js";

/**
 * Rebuilds the code a fleet runs, from the code it had before its first guard
 * and the public list of guards. If every hash matches, nothing else was added.
 * @param {import("./cliquet.js").Cliquet} cliquet
 * @param {import("./engine.js").Engine} engine @param {string} tag
 * @returns {Promise<{ original: string, live: string, guards: any[] }>}
 */
export async function verify(cliquet, engine, tag) {
  const [fleet, liveCode] = await Promise.all([
    cliquet.read("fleet", { tag }),
    cliquet.read("live_code", { tag }),
  ]);
  const live = hex(liveCode);
  const original = fleet.guards.length > 0 ? hex(fleet.guards[0].before) : live;
  /** @type {Uint8Array} */
  let code = await cliquet.network.wasmOf(original);
  if (hex(sha256(code)) !== original) throw new Error("The network gave other code than asked.");
  for (const { number, doors, rule, after } of fleet.guards) {
    code = engine.patch(code, doors, rule, number);
    if (hex(sha256(code)) !== hex(after)) throw new Error(`Guard ${number} is not what it says.`);
  }
  if (hex(sha256(code)) !== live) throw new Error("The live code is not the last patch.");
  return { original, live, guards: fleet.guards };
}
