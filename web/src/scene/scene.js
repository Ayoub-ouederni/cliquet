// @ts-check
/** The drawing, and everything that can move in it. */
import { building, HEIGHT, PLACES, shutter, WIDTH } from "./building.js";
import { GOLD, group, INK, PAPER, ratchet, RED, SVG } from "./draw.js";
import { cart, dog, hen, raccoon, sack, tortoise } from "./people.js";

const TEETH = 14;
const FLOOR = 624;
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const small = matchMedia("(max-width: 760px)");

/** Where the camera can look, all in the same proportions. */
const VIEWS = {
  bank: [0, 0, WIDTH, HEIGHT],
  loans: [505, 385, 690, 506],
  office: [500, 100, 460, 337],
  signers: [150, 100, 460, 337],
  counter: [150, 392, 640, 469],
  vaults: [146, 380, 660, 484],
};

/** @param {number} ms */
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** @param {number} t */
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** Runs `draw` with a number going from 0 to 1. @param {number} ms @param {(t: number) => void} draw @returns {Promise<void>} */
function animate(ms, draw) {
  if (ms === 0 || calm.matches || document.hidden) {
    draw(1);
    return Promise.resolve();
  }
  return new Promise((done) => {
    const start = performance.now();
    const step = (/** @type {number} */ now) => {
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      draw(ease(t));
      if (t < 1) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });
}

export class Scene {
  /** What the camera sees: x, y, width, height. @type {number[]} */
  frame;
  /** @type {keyof typeof VIEWS} */
  view = "bank";
  /** Where the thief is, from the left. @type {number} */
  thiefAt;
  /** @type {number} */
  henAt;
  /** Of the crank, in degrees. @type {number} */
  angle;
  /** Stolen so far. */
  sacks = 0;

  /** @param {HTMLElement} host */
  constructor(host) {
    const { crank, doors } = PLACES;
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.setAttribute("role", "img");
    this.svg.setAttribute("aria-label", "A bank at night, cut open to show every room");
    this.svg.append(
      group(building),
      group(
        `<g class="shaft" fill="none"><path d="M${crank.x} ${crank.y} V396 H${doors.borrow} V409 M${doors.borrow_to} 396 V409" stroke="${INK}" stroke-width="9"/><path d="M${crank.x} ${crank.y} V396 H${doors.borrow} V409 M${doors.borrow_to} 396 V409" stroke="${GOLD}" stroke-width="4" stroke-dasharray="7 5"/></g>
        ${Object.keys(doors).map(shutter).join("")}
        <g class="wheel" transform="translate(${crank.x} ${crank.y})"><circle r="56" fill="#93512b" stroke="${INK}" stroke-width="3.5"/><g class="turning"><path d="${ratchet(TEETH, 47, 36)}" fill="#aab4c5" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><circle r="23" fill="#8793a8" stroke="${INK}" stroke-width="3"/><path d="M0 0 H${crank.handle}" stroke="${INK}" stroke-width="15" stroke-linecap="round"/><path d="M0 0 H${crank.handle}" stroke="#d5dbe6" stroke-width="7" stroke-linecap="round"/><circle r="8" fill="${GOLD}" stroke="${INK}" stroke-width="3"/><circle cx="${crank.handle}" r="10" fill="${RED}" stroke="${INK}" stroke-width="3.5"/></g>
        <g transform="translate(-20 -66)"><g class="pawl"><path d="M-8 -7 Q2 -14 10 -5 L26 21 L16 24 L-4 8 Q-14 2 -8 -7 Z" fill="${GOLD}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/></g><circle r="4.5" fill="${INK}"/></g></g>
        <g class="signer-a" transform="translate(232 374) scale(.92)">${tortoise("one", "#7d3b52", "#c8583a")}</g>
        <g class="signer-b" transform="translate(428 374) scale(.92)">${tortoise("two", "#3b6d6b", "#d6a13a")}</g>
        <g class="dog" transform="translate(712 374) scale(.92)">${dog}</g><g class="dog-arm"><path class="sleeve-line" fill="none" stroke="${INK}" stroke-width="20" stroke-linecap="round"/><path class="sleeve" fill="none" stroke="#31497c" stroke-width="13" stroke-linecap="round"/><circle class="paw" r="9" fill="#b9824f" stroke="${INK}" stroke-width="3.5"/></g>
        <g class="hen"><g class="figure">${hen}</g></g>
        <g class="cart" transform="translate(${PLACES.cart} 638)">${cart}<g class="loot"></g></g>
        <g class="raccoon"><g class="figure">${raccoon}</g></g>
        <g class="effects"></g><g class="speech"></g>`,
      ),
    );
    host.append(this.svg);
    this.look("bank");
    small.addEventListener("change", () => this.look(this.view));
    /** @type {Record<string, SVGElement>} */
    this.part = {};
    for (const name of [
      "raccoon",
      "hen",
      "dog",
      "dog-arm",
      "turning",
      "pawl",
      "effects",
      "speech",
      "loot",
      "sun",
      "hour",
      "minute",
      "signer-a",
      "signer-b",
    ]) {
      this.part[name] = /** @type {SVGElement} */ (this.svg.querySelector(`.${name}`));
    }
    this.reset();
  }

  /** Back to 3 a.m., before anything happened. */
  reset() {
    /** @type {Record<string, number>} */
    this.closed = {};
    this.sacks = 0;
    this.part.loot.replaceChildren();
    this.part.effects.replaceChildren();
    this.#placeCrank(60);
    this.#placeThief(PLACES.street, -1);
    this.#placeHen(455);
    this.guardian("asleep");
    this.signers(false, false);
    this.shutters(Object.keys(PLACES.doors), 0, 0);
    this.clock(180);
    this.dawn(0);
    this.say(null);
    this.look("bank");
    const empty = { balance: 0, code: "····", left: null };
    this.vaults([empty, empty, empty], 1);
  }

  /**
   * On a small screen, looks at one part of the bank instead of all of it.
   * @param {keyof typeof VIEWS} view
   */
  look(view) {
    this.view = view;
    const [x, y, w, h] = small.matches ? VIEWS[view] : VIEWS.bank;
    const from = this.frame ?? [x, y, w, h];
    this.frame = [x, y, w, h];
    return animate(600, (t) => {
      const now = this.frame.map((to, i) => from[i] + (to - from[i]) * t);
      this.svg.setAttribute("viewBox", now.map((n) => n.toFixed(1)).join(" "));
    });
  }

  // The bank.

  /** @param {number} minutes since midnight */
  clock(minutes) {
    this.part.hour.setAttribute("transform", `rotate(${minutes / 2} 535 118)`);
    this.part.minute.setAttribute("transform", `rotate(${(minutes % 60) * 6} 535 118)`);
  }

  /** @param {number} t 0 at night, 1 in the morning */
  dawn(t) {
    this.svg.style.setProperty("--dawn", String(t));
    this.part.sun.setAttribute("transform", `translate(0 ${700 - 560 * t})`);
    this.svg.classList.toggle("morning", t > 0.55);
  }

  /**
   * What the vaults hold and run.
   * @param {{ balance: number, code: string, left: number | null }[]} vaults
   * @param {number} full what a full vault holds
   */
  vaults(vaults, full) {
    vaults.forEach(({ balance, code, left }, i) => {
      const g = /** @type {SVGElement} */ (this.svg.querySelector(`[data-vault="${i}"]`));
      const set = (/** @type {string} */ part, /** @type {string} */ text) => {
        const label = /** @type {SVGElement} */ (g.querySelector(part));
        if (label.textContent !== text) label.textContent = text;
      };
      const level = /** @type {SVGElement} */ (g.querySelector(".level"));
      level.style.transform = `translateY(${8 + 86 * (1 - Math.min(1, balance / full))}px)`;
      set(".balance", `${balance.toLocaleString("en-US")} XLM`);
      const plate = /** @type {SVGElement} */ (g.querySelector(".plate-code"));
      if (plate.dataset.code && plate.dataset.code !== code) flash(plate, "flip");
      plate.dataset.code = code;
      set(".hash", code.slice(0, 4));
      g.classList.toggle("capped", left !== null);
      if (left !== null) set(".left", left.toLocaleString("en-US"));
    });
  }

  /** @param {string[]} doors @param {number} closed from 0, open, to 1, closed @param {number} [ms] */
  shutters(doors, closed, ms = 900) {
    return Promise.all(
      doors.map((door) => {
        const from = this.closed[door] ?? 0;
        this.closed[door] = closed;
        const curtain = /** @type {SVGElement} */ (this.svg.querySelector(`.shutter.${door}`));
        return animate(ms, (t) => {
          const now = from + (closed - from) * t;
          curtain.setAttribute("transform", `translate(0 ${(-160 * (1 - now)).toFixed(1)})`);
        });
      }),
    );
  }

  /** A coin travels from a vault to a door or to the counter. @param {number} vault @param {"borrow" | "borrow_to" | "counter"} to */
  async money(vault, to) {
    const from = PLACES.vaults[vault];
    const end = to === "counter" ? 286 : PLACES.doors[to];
    const coin = group(`<circle r="9" fill="${GOLD}" stroke="${INK}" stroke-width="3"/>`);
    this.part.effects.append(coin);
    const path = /** @type {SVGPathElement} */ (document.createElementNS(SVG, "path"));
    path.setAttribute("d", `M${from} 704 V652 H${end} V612`);
    const length = path.getTotalLength();
    await animate(700, (t) => {
      const { x, y } = path.getPointAtLength(length * t);
      coin.setAttribute("transform", `translate(${x} ${y})`);
    });
    coin.remove();
  }

  // The thief.

  /** @param {number} x @param {1 | -1} facing @param {number} [hop] */
  #placeThief(x, facing, hop = 0) {
    this.thiefAt = x;
    this.part.raccoon.setAttribute(
      "transform",
      `translate(${x} ${FLOOR + 8 - hop}) scale(${facing} 1)`,
    );
  }

  /** @param {number} to */
  async #thiefRuns(to) {
    const from = this.thiefAt;
    const facing = to < from ? -1 : 1;
    this.part.raccoon.classList.add("running");
    const steps = Math.abs(to - from) / 46;
    await animate(Math.abs(to - from) * 2.6, (t) => {
      const hop = Math.abs(Math.sin(t * steps * Math.PI)) * 9;
      this.#placeThief(from + (to - from) * t, facing, hop);
    });
    this.part.raccoon.classList.remove("running");
  }

  /** The thief goes to a door and gets busy there. @param {"borrow" | "borrow_to"} door */
  async thiefGoes(door) {
    await this.#thiefRuns(PLACES.doors[door] + 30);
    this.part.raccoon.classList.add("busy");
  }

  async thiefLeavesRich() {
    this.part.raccoon.classList.remove("busy");
    this.part.raccoon.classList.add("loaded");
    await this.#thiefRuns(PLACES.street);
    this.part.raccoon.classList.remove("loaded");
    const at = this.sacks++;
    const x = [-40, -8, 22, -24, 8][at % 5];
    const y = at < 3 ? -52 : -86;
    this.part.loot.append(group(`<g transform="translate(${x} ${y}) scale(.72)">${sack}</g>`));
    this.#placeThief(PLACES.street, -1);
  }

  /** @param {"borrow" | "borrow_to"} door @param {string} why */
  async thiefBounces(door, why) {
    this.part.raccoon.classList.remove("busy");
    this.stamp(PLACES.doors[door] - 34, 556, why);
    await animate(380, (t) => {
      this.#placeThief(PLACES.doors[door] + 30 + 74 * t, -1, Math.sin(t * Math.PI) * 40);
    });
    await wait(calm.matches ? 0 : 500);
    await this.#thiefRuns(PLACES.street);
    this.#placeThief(PLACES.street, -1);
  }

  // The customer.

  /** @param {number} x @param {1 | -1} [facing] @param {number} [hop] */
  #placeHen(x, facing = 1, hop = 0) {
    this.henAt = x;
    this.part.hen.setAttribute(
      "transform",
      `translate(${x} ${FLOOR + 2 - hop}) scale(${facing} 1)`,
    );
  }

  async henPaid() {
    this.part.hen.classList.add("paid");
    await animate(700, (t) =>
      this.#placeHen(this.henAt, 1, Math.abs(Math.sin(t * 3 * Math.PI)) * 16),
    );
  }

  // The guardian.

  /** @param {"asleep" | "awake" | "rogue"} mood */
  guardian(mood) {
    this.part.dog.classList.remove("asleep", "awake", "rogue");
    this.part.dog.classList.add(mood);
    this.svg.classList.toggle("alarm", mood === "awake");
  }

  /** @param {number} degrees */
  #placeCrank(degrees) {
    const { x, y, handle } = PLACES.crank;
    this.angle = degrees;
    this.part.turning.setAttribute("transform", `rotate(${degrees})`);
    const a = (degrees * Math.PI) / 180;
    const [hx, hy] = [x + handle * Math.cos(a), y + handle * Math.sin(a)];
    const [sx, sy] = [735, 285];
    const bend = `M${sx} ${sy} Q${(sx + hx) / 2 - 6} ${Math.max(sy, hy) + 24} ${hx.toFixed(1)} ${hy.toFixed(1)}`;
    for (const line of this.part["dog-arm"].querySelectorAll("path")) line.setAttribute("d", bend);
    const paw = /** @type {SVGElement} */ (this.part["dog-arm"].querySelector(".paw"));
    paw.setAttribute("transform", `translate(${hx.toFixed(1)} ${hy.toFixed(1)})`);
    // The pawl climbs each tooth, then drops behind it.
    const climb = (((degrees * TEETH) / 360) % 1) * 16;
    this.part.pawl.setAttribute("transform", `rotate(${-climb})`);
  }

  /** Turns the crank the one way it goes. @param {number} [turns] */
  async crank(turns = 1) {
    const from = this.angle;
    await animate(1100 * turns, (t) => this.#placeCrank(from + 360 * turns * t));
    this.#placeCrank(from % 360);
  }

  /** Tries to turn it back. The pawl holds. @param {string} why */
  async crankJams(why) {
    const from = this.angle;
    this.stamp(594, 300, why);
    await animate(520, (t) =>
      this.#placeCrank(from - Math.abs(Math.sin(t * 4 * Math.PI)) * 7 * (1 - t)),
    );
    this.#placeCrank(from);
  }

  // The signers.

  /** @param {boolean} first awake @param {boolean} second awake */
  signers(first, second) {
    this.part["signer-a"].classList.toggle("awake", first);
    this.part["signer-b"].classList.toggle("awake", second);
  }

  // Words.

  /** A red stamp that lands on the drawing and fades. @param {number} x @param {number} y @param {string} why */
  stamp(x, y, why) {
    const width = Math.max(150, why.length * 15 + 34);
    const mark = group(
      `<g class="stamp"><rect x="${-width / 2}" y="-36" width="${width}" height="72" rx="6" fill="${PAPER}" stroke="${RED}" stroke-width="6"/><rect x="${-width / 2 + 8}" y="-28" width="${width - 16}" height="56" rx="3" fill="none" stroke="${RED}" stroke-width="2"/><text class="refused" y="-8" text-anchor="middle">REFUSED</text><text class="why" y="18" text-anchor="middle">${why}</text></g>`,
    );
    const at = Math.min(WIDTH - width / 2 - 20, Math.max(width / 2 + 20, x));
    mark.setAttribute("transform", `translate(${at} ${y}) rotate(-7)`);
    this.part.effects.append(mark);
    setTimeout(() => mark.remove(), 3600);
  }

  /** Someone says something. An empty text ends it. @param {"thief" | "guardian" | "customer" | "signers" | null} who @param {string} [text] */
  say(who, text = "") {
    this.part.speech.replaceChildren();
    if (!who || !text) return;
    const spots = {
      thief: [this.thiefAt, 470],
      guardian: [722, 188],
      customer: [this.henAt - 20, 486],
      signers: [330, 188],
    };
    const [x, y] = spots[who];
    const bubble = group(
      `<path fill="${PAPER}" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><text text-anchor="middle">${text}</text>`,
    );
    bubble.setAttribute("class", "bubble");
    this.part.speech.append(bubble);
    const label = /** @type {SVGTextElement} */ (bubble.querySelector("text"));
    const half = label.getComputedTextLength() / 2 + 18;
    // Downstairs, the customer's words stay clear of the sign over the counter.
    const start = who === "customer" ? x - 34 : x - half;
    const left = Math.min(WIDTH - 2 * half - 14, Math.max(14, start));
    label.setAttribute("x", String(left + half));
    // Upstairs, the words float over the roof so as not to hide the bank's name.
    const lift = y < 300 ? 44 : 0;
    label.setAttribute("y", String(y - 17 - lift));
    /** @type {SVGElement} */ (bubble.querySelector("path")).setAttribute(
      "d",
      `M${left + 10} ${y - 44 - lift} H${left + 2 * half - 10} q10 0 10 10 v22 q0 10 -10 10 H${x + 14} L${x} ${y + 14} L${x - 8} ${y - 2 - lift} H${left + 10} q-10 0 -10 -10 v-22 q0 -10 10 -10 Z`,
    );
  }
}

/** Restarts a CSS animation. @param {SVGElement} element @param {string} name */
function flash(element, name) {
  element.classList.remove(name);
  element.getBoundingClientRect();
  element.classList.add(name);
}
