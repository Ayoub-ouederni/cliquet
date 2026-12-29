#!/usr/bin/env node
// @ts-check
/** The command line: the same client as the page, for teams and their bots. */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { COMMANDS } from "./commands.js";
import { Network, Refused, TESTNET } from "../client/network.js";
import { artifact, deployment, loadEngine, xlmContract } from "../client/node.js";
import { Cliquet } from "../client/cliquet.js";
import { CannotPatch } from "../client/engine.js";
import { REASONS } from "../client/inspect.js";
import { preparePractice } from "../client/practice.js";

const HELP = `Cliquet: emergency patches for Stellar contracts that can only say no.

Try it
  drill                               a thief, a bot on guard, and the time it takes

Look (no key needed)
  inspect <contract>                  can it join a fleet, and which functions can be guarded
  preview <contract> <function>...    the patch, before anything is sent; --cap, --per,
                                      --distinct, --without, --out. Give a fleet instead,
                                      for the exact hash of its next patch
  compare <before> <after>            what differs between two versions of a contract
  status <fleet>                      who can do what, and the guards in force
  verify <fleet>                      rebuild the live code from the public list of guards

Decide (with the key of an account in CLIQUET_SECRET)
  open <name> <contract>              open a fleet for this code; --config fleet.json
  adopt <fleet> <contract>            bring in a live contract through its upgrade function
  close <fleet> <function>...         refuse every call
  cap <fleet> <total> <function>...   let this much through in total, on each contract, or
                                      over each period with --per 1d, 12h, 30m, 90s or, for
                                      contracts that count ledgers, 17280l
  distinct <fleet> <function>...      refuse when two arguments are the same, as in
                                      swap:token_in:token_out
  without <fleet> <field>=<number> <function>...
                                      refuse a list with such an item, as in request_type=4
  propose <fleet> lift <guard> | replace <hash> | configure <fleet.json>
  approve | execute | cancel <fleet> <proposal>

Guard
  watch <fleet> <function>...         patch by itself when more than --drop 10 % of the
                                      money leaves within --window 300 seconds, or, for a
                                      pool, when a share loses 0.5 % of its worth;
                                      --vault (repeat it), --token, --weight <token>=80 (one
                                      for each token of the pool), --supply total_supply,
                                      --cap, --per, --distinct, --without, --webhook

A <contract> is an address (C...) or a .wasm file. Totals are in the smallest
unit of the token. A capped function counts its argument called "amount", or the
one you give by name or by position from 0, as in borrow:1.

Options
  --network <name or file.json>       testnet (default), practice (offline, for the drill),
                                      or a file with rpcUrl, passphrase and cliquet
  --json                              print results as JSON
`;

const OPTIONS = /** @type {const} */ ({
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  network: { type: "string", default: "testnet" },
  cap: { type: "string" },
  per: { type: "string" },
  distinct: { type: "boolean" },
  without: { type: "string" },
  out: { type: "string" },
  config: { type: "string" },
  vault: { type: "string", multiple: true },
  token: { type: "string" },
  weight: { type: "string", multiple: true },
  supply: { type: "string", default: "total_supply" },
  drop: { type: "string" },
  window: { type: "string", default: "300" },
  webhook: { type: "string" },
});

/** @param {string} name */
async function connect(name) {
  if (name === "practice") return preparePractice(artifact);
  if (name === "testnet") {
    const deployed = deployment("testnet");
    return { network: new Network(TESTNET), deployed };
  }
  const { cliquet, ...settings } = JSON.parse(readFileSync(name, "utf8"));
  const network = new Network({ name, ...settings });
  const token = xlmContract(settings.passphrase);
  return { network, deployed: { cliquet: { contract: cliquet }, token } };
}

/** @param {unknown} e */
function explain(e) {
  if (e instanceof CannotPatch) return REASONS[e.message] ?? e.message;
  const { reason, message, detail } = /** @type {any} */ (e);
  if (reason) return `Refused: ${reason.name}. ${reason.meaning}`;
  if (e instanceof Refused)
    return `Refused: ${message}\n${detail === message ? "" : detail}`.trim();
  return message;
}

async function main() {
  const { values: options, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [name, ...args] = positionals;
  if (options.help || !name) return console.log(HELP);
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  if (!command) throw new Error(`There is no command ${name}. Run it with --help to see them all.`);
  const { network, deployed } = await connect(options.network);
  const result = await command({
    args,
    options,
    network,
    deployed,
    engine: await loadEngine(),
    cliquet: new Cliquet(network, deployed.cliquet.contract, artifact("cliquet")),
    say: (words) => options.json || console.log(words),
  });
  if (options.json && result !== undefined) {
    const plain = (/** @type {string} */ _key, /** @type {any} */ value) => {
      if (typeof value === "bigint") return value.toString();
      return value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value;
    };
    console.log(JSON.stringify(result, plain, 2));
  }
}

main().catch((e) => {
  console.error(explain(e));
  process.exitCode = 1;
});
