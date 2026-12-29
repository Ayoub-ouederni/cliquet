// @ts-check
/**
 * The theft of August 2026, from `deployments/august-2026.json`, and what would
 * have been left if a guardian had woken up at some point of that night.
 */
import { $, count, fill, h, link, short } from "./dom.js";
import { END, Night } from "./scene/night.js";

/** @typedef {import("./scene/night.js").Theft} Theft */

const EXPLORER = "https://stellar.expert/explorer/public/tx/";
/** Moments worth a button, in seconds after the first theft. */
const MOMENTS = /** @type {[string, number][]} */ ([
  ["A bot, 5 seconds later", 5],
  ["Someone, 8 minutes later", 480],
  ["20 minutes later", 1_200],
  ["Nobody", END],
]);

/** @param {number} seconds */
function spell(seconds) {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export async function showAugust() {
  /** @type {{ start: string, thefts: Theft[] }} */
  const { start, thefts } = await (await fetch("deployments/august-2026.json")).json();
  const all = thefts.reduce((sum, { usdc }) => sum + usdc, 0);
  /** The time on the ledger's clock. @param {number} seconds */
  const clock = (seconds) =>
    new Date(Date.parse(start) + seconds * 1000)
      .toLocaleTimeString("en-US", { timeZone: "UTC" })
      .replace("AM", "a.m.");

  /** @param {number} now */
  const plates = (now) => {
    const taken = thefts.reduce((sum, t) => sum + (t.seconds <= now ? t.usdc : 0), 0);
    const saved = all - taken;
    $("#taken b").textContent = count(Math.round(taken));
    $("#saved b").textContent = count(Math.round(saved));
    $("#saved small").textContent = `${Math.round((100 * saved) / all)}% of it`;
    const visits = thefts.filter((t) => t.seconds <= now).length;
    $("#taken small").textContent = `in ${visits} ${visits === 1 ? "visit" : "visits"}`;
  };

  const slider = /** @type {HTMLInputElement} */ ($("#alarm"));
  slider.max = String(END);
  const words = (/** @type {number} */ seconds) => {
    const late = seconds > /** @type {Theft} */ (thefts.at(-1)).seconds;
    const when = `${clock(seconds)}, ${spell(seconds)} after the first theft`;
    slider.setAttribute("aria-valuetext", late ? "Nobody wakes up" : when);
    fill(
      $("#woken"),
      late
        ? "Nobody wakes up. This is what happened."
        : ["The guardian wakes up at ", h("b", {}, when.replace(/:\d\d a/, " a")), "."],
    );
    for (const button of $("#moments").querySelectorAll("button[aria-pressed]"))
      button.setAttribute("aria-pressed", String(Number(button.value) === seconds));
  };

  const set = (/** @type {number} */ seconds) => {
    slider.value = String(seconds);
    const now = Number(slider.value);
    night.show(now);
    plates(now);
    words(now);
  };
  const night = new Night($("#night"), thefts, {
    clock,
    link: (tx) => EXPLORER + tx,
    words: ({ seconds, usdc }, i) =>
      `Visit ${i + 1}, at ${clock(seconds)}: ${count(Math.round(usdc))} USDC`,
    onDrag: set,
  });
  slider.addEventListener("input", () => set(Number(slider.value)));
  const play = () => night.play(Number(slider.value), plates);
  fill(
    $("#moments"),
    MOMENTS.map(([label, seconds]) =>
      h("button", { value: seconds, ariaPressed: "false", onclick: () => set(seconds) }, label),
    ),
    h("button", { className: "main", onclick: play }, "Play the night"),
  );
  set(1_200);

  // The first time it is in sight, the night plays by itself.
  const watch = new IntersectionObserver(
    ([{ isIntersecting }]) => {
      if (!isIntersecting) return;
      watch.disconnect();
      if (Number(slider.value) === 1_200) play();
    },
    { threshold: 0.6 },
  );
  watch.observe($("#night"));

  fill(
    $("#visits"),
    thefts.map(({ seconds, usdc, tx }, i) =>
      h(
        "tr",
        {},
        h("td", {}, `${i + 1}. ${clock(seconds)}`),
        h(
          "td",
          {},
          `${usdc.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`,
        ),
        h("td", {}, link(EXPLORER + tx, short(tx))),
      ),
    ),
  );
}
