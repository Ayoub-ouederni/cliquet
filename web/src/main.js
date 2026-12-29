// @ts-check
import { Engine } from "../../client/engine.js";
import { Network, TESTNET } from "../../client/network.js";
import { preparePractice } from "../../client/practice.js";
import { showAugust } from "./august.js";
import { $, h } from "./dom.js";
import { showEvidence } from "./evidence.js";
import { setUpInspector } from "./inspect.js";
import { Receipts } from "./receipts.js";
import { portrait } from "./scene/people.js";
import { Scene } from "./scene/scene.js";
import { Story } from "./story.js";

/** Compiled files, by name. @type {any} */
const wasm = {};
const FILES = ["cliquet", "cliquet_playground", "demo_vault", "demo_vault_fixed", "patch_engine"];

/** @param {string[]} names */
async function load(names) {
  await Promise.all(
    names.map(async (name) => {
      const response = await fetch(`artifacts/${name}.wasm`);
      if (!response.ok) throw new Error(`Could not load ${name}.wasm`);
      wasm[name] ??= new Uint8Array(await response.arrayBuffer());
    }),
  );
}

/** A network with the contracts on it. @param {string} name */
async function connect(name) {
  if (name === "practice") {
    await load(["local_network"]);
    return { ...(await preparePractice((file) => wasm[file])), delay: 20 };
  }
  const deployed = await (await fetch("deployments/testnet.json")).json();
  return { network: new Network(TESTNET), deployed, delay: 45 };
}

for (const face of document.querySelectorAll("[data-face]")) {
  face.innerHTML = portrait(/** @type {HTMLElement} */ (face).dataset.face ?? "");
}
const scene = new Scene($("#scene"));
/** @type {Story | null} */
let story = null;

/** Counts the visits, so that a slow start never replaces a newer one. */
let visits = 0;

/** Starts a new visit. @param {string} name of the network */
async function visit(name) {
  const mine = ++visits;
  story?.stop();
  story = null;
  const switches = document.querySelectorAll("#network button");
  for (const button of switches) button.setAttribute("aria-pressed", String(button.id === name));
  const panel = $("#panel");
  panel.replaceChildren(h("p", { className: "loading" }, "Opening the doors…"));
  const connection = await connect(name).catch((e) => {
    console.error(e);
    return null;
  });
  if (mine !== visits) return;
  if (!connection) {
    panel.replaceChildren(
      h("p", { className: "loading" }, "This network could not be reached. Try again in a moment."),
    );
    return;
  }
  const { network, deployed, delay } = connection;
  story = new Story({
    network,
    deployed,
    delay,
    wasm,
    engine,
    scene,
    receipts: new Receipts($("#receipts"), network),
    panel,
    sheet: $("#sheet"),
    practice: name === "practice" ? null : () => visit("practice"),
  });
}

for (const name of ["testnet", "practice"])
  $(`#${name}`).addEventListener("click", () => visit(name));
$("#again").addEventListener("click", () =>
  visit($("#practice[aria-pressed=true]") ? "practice" : "testnet"),
);

await load(FILES);
const engine = await Engine.load(/** @type {BufferSource} */ (wasm.patch_engine));
setUpInspector(engine, wasm.demo_vault);
showAugust();
showEvidence();
await visit(
  new URLSearchParams(location.search).get("network") === "practice" ? "practice" : "testnet",
);
