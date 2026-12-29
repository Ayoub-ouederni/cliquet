// @ts-check
/** The transactions we played on the test network, from `deployments/evidence.json`. */
import { Network, TESTNET } from "../../client/network.js";
import { $, fill, h, link, short } from "./dom.js";

export async function showEvidence() {
  const { stories, playedAt } = await (await fetch("deployments/evidence.json")).json();
  const network = new Network(TESTNET);
  const outcome = (/** @type {string} */ result) => {
    if (result === "ok") return h("td", { className: "ok" }, "accepted");
    if (result === "checked") return h("td", { className: "ok" }, "true");
    return h("td", { className: "no" }, result);
  };
  fill(
    $("#stories"),
    stories.map((/** @type {any} */ { title, steps }, /** @type {number} */ i) =>
      h(
        "details",
        { open: i === 0 },
        h("summary", {}, title, h("small", {}, ` ${steps.length} steps`)),
        h(
          "table",
          {},
          h(
            "tbody",
            {},
            steps.map((/** @type {any} */ { what, result, tx }) =>
              h(
                "tr",
                {},
                h("td", {}, what),
                outcome(result),
                h("td", {}, tx && link(network.link("tx", tx), short(tx))),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  $("#played").textContent = new Date(playedAt).toLocaleDateString("en-US", { dateStyle: "long" });
}
