// @ts-check
/**
 * The night of 25 August 2026, from left to right. Every sack stands at its
 * time. The guardian's gate is where the street ends and the bank begins: what
 * the thief took before it is only a chalk mark, and the rest stays inside.
 */
import { GOLD, group, INK, PAPER, ratchet, RED, SVG } from "./draw.js";
import { animate, wait } from "./motion.js";
import { cart, dog, raccoon, sack } from "./people.js";

/** @typedef {{ seconds: number, usdc: number, tx: string }} Theft */

/** The end of the drawing, just after the last theft, in seconds. */
export const END = 3_180;

/**
 * For a computer and for a phone. `from` and `to` are the first theft and the
 * end, and `loose` is how far from its time a sack may roll.
 */
const SHAPES = {
  wide: {
    ...{ width: 1240, height: 500, from: 232, to: 1090, floor: 436, deck: 184 },
    ...{ sacks: 1.12, loose: 36, thief: 0.8 },
  },
  tall: {
    ...{ width: 620, height: 590, from: 118, to: 474, floor: 520, deck: 180 },
    ...{ sacks: 0.94, loose: 30, thief: 0.62 },
  },
};

const CHALK = `<path d="M-22 0 Q-32 -30 -10 -42 L-14 -54 Q0 -48 14 -54 L10 -42 Q32 -30 22 0 Z" fill="${PAPER}" fill-opacity=".07" stroke="${PAPER}" stroke-width="3" stroke-dasharray="7 5" stroke-linejoin="round"/>`;

/** @param {number} from @param {number} to @param {number} step @param {(x: number) => string} draw */
const every = (from, to, step, draw) => {
  let all = "";
  for (let x = from; x < to; x += step) all += draw(x);
  return all;
};

/** @param {typeof SHAPES.wide} shape */
const street = ({ width, height, floor }) => `
  <rect width="${width}" height="${height}" fill="#1b2747"/>
  <rect y="${floor * 0.42}" width="${width}" height="${floor}" fill="#22325a"/><rect y="${floor * 0.72}" width="${width}" height="${floor}" fill="#2b3f6f"/>
  <g fill="${PAPER}">${every(24, width, 71, (x) => `<circle cx="${x}" cy="${20 + ((x * 47) % 170)}" r="${x % 3 ? 1.6 : 2.6}"/>`)}</g>
  <g transform="translate(66 74)"><circle r="34" fill="#f4e6b8" stroke="${INK}" stroke-width="4"/><circle cx="-12" cy="-10" r="7" fill="#dccb95"/><circle cx="12" cy="8" r="9" fill="#dccb95"/></g>
  <path fill="#131b33" d="M0 ${floor} V${floor - 130} ${every(0, width, 210, (x) => `H${x + 40} V${floor - 96 - ((x * 3) % 60)} H${x + 92} V${floor - 60} H${x + 124} v-90 l18 -20 l18 20 v40 H${x + 210}`)} V${floor} Z"/>
  <g fill="#e9b949" opacity=".7">${every(58, width, 210, (x) => `<rect x="${x}" y="${floor - 66}" width="9" height="13"/><rect x="${x + 84}" y="${floor - 118}" width="9" height="13"/>`)}</g>`;

/** @param {typeof SHAPES.wide} shape */
const ground = ({ width, height, floor }) => `
  <rect y="${floor}" width="${width}" height="${height - floor}" fill="#2a2433"/>
  <rect x="-4" y="${floor}" width="${width + 8}" height="20" fill="#8f8a92" stroke="${INK}" stroke-width="4"/>
  <path d="${every(50, width, 82, (x) => `M${x} ${floor + 2} v16 `)}" stroke="${INK}" stroke-width="3"/>`;

/** @param {typeof SHAPES.wide} shape */
const bank = ({ width, floor }) => `
  <rect width="${width}" height="${floor}" fill="#dfbf7c"/>
  <path d="${every(18, width, 36, (x) => `M${x} 34 V${floor - 92} `)}" stroke="#d6b36b" stroke-width="13"/>
  <rect width="${width}" height="34" fill="#c9b48a"/><path d="M0 34 H${width}" stroke="${INK}" stroke-width="4"/>
  <rect y="${floor - 92}" width="${width}" height="92" fill="#2d6a68"/><path d="M0 ${floor - 92} H${width}" stroke="${INK}" stroke-width="3.5"/>
  <path d="${every(40, width, 92, (x) => `M${x} ${floor - 80} V${floor - 12} `)}" stroke="${INK}" stroke-opacity=".25" stroke-width="4"/>
  ${every(width < 700 ? 150 : 200, width, width < 700 ? 160 : 210, (x) => `<path d="M${x} 34 V64" stroke="${INK}" stroke-width="4"/><path d="M${x - 24} 84 L${x - 84} ${floor} H${x + 84} L${x + 24} 84 Z" fill="#fff3c4" opacity=".26"/><path d="M${x - 28} 84 Q${x} 48 ${x + 28} 84 Z" fill="#2d6a68" stroke="${INK}" stroke-width="3.5"/>`)}
  <rect y="${floor - 10}" width="${width}" height="10" fill="#6b4428"/><path d="M0 ${floor - 10} H${width}" stroke="${INK}" stroke-width="3"/>`;

/** The gate and the guardian over it, around x = 0. @param {typeof SHAPES.wide} shape */
const gate = ({ floor, deck }) => {
  const tall = floor - deck;
  return `
  <clipPath id="night-gate"><rect x="-27" y="${deck}" width="54" height="${tall}"/></clipPath>
  <rect x="-27" y="${deck}" width="54" height="${tall}" fill="#20283f"/>
  <g clip-path="url(#night-gate)"><g class="curtain"><rect x="-27" y="${deck}" width="54" height="${tall}" fill="#9aa5b8"/><path d="${every(deck + 36, floor, 16, (y) => `M-27 ${y} h54 `)}" stroke="#66738a" stroke-width="4"/><rect x="-27" y="${floor - 14}" width="54" height="14" fill="${RED}" stroke="${INK}" stroke-width="3"/></g></g>
  <path d="M-33 ${floor} V${deck} M33 ${floor} V${deck}" stroke="${INK}" stroke-width="16"/><path d="M-33 ${floor} V${deck} M33 ${floor} V${deck}" stroke="#c9b48a" stroke-width="8.5"/>
  <g class="post"><g transform="translate(0 ${deck}) scale(.8)">
    <circle cx="98" cy="-76" r="53" fill="#93512b" stroke="${INK}" stroke-width="3.5"/><path d="M98 -24 V0" stroke="${INK}" stroke-width="13"/>
    <g transform="translate(98 -76)"><g class="turning"><path d="${ratchet(14, 45, 34)}" fill="#aab4c5" stroke="${INK}" stroke-width="3.5" stroke-linejoin="round"/><circle r="22" fill="#8793a8" stroke="${INK}" stroke-width="3"/></g><path d="M0 0 L16 34" stroke="${INK}" stroke-width="15" stroke-linecap="round"/><path d="M0 0 L16 34" stroke="#d5dbe6" stroke-width="7" stroke-linecap="round"/><circle r="8" fill="${GOLD}" stroke="${INK}" stroke-width="3"/></g>
    <g transform="scale(.92)"><g class="dog">${dog}</g><g class="snore"><text x="58" y="-168">z</text><text x="76" y="-190">z</text><text x="98" y="-216">Z</text></g></g>
    <path d="M24 -88 Q66 -12 114 -42" fill="none" stroke="${INK}" stroke-width="20" stroke-linecap="round"/><path d="M24 -88 Q66 -12 114 -42" fill="none" stroke="#31497c" stroke-width="13" stroke-linecap="round"/><circle cx="114" cy="-42" r="9.5" fill="#b9824f" stroke="${INK}" stroke-width="3.5"/>
  </g></g>
  <rect x="-54" y="${deck - 2}" width="190" height="27" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="3.5"/>
  <text class="rule" x="41" y="${deck + 16.5}" text-anchor="middle"></text>`;
};

/**
 * Where each sack goes: near its time, and as low as those before it allow.
 * @param {Theft[]} thefts @param {typeof SHAPES.wide} shape
 */
function pile(thefts, { from, to, floor, sacks, loose }) {
  /** @type {{ x: number, y: number, half: number, tall: number, scale: number }[]} */
  const placed = [];
  for (const { seconds, usdc } of thefts) {
    // As much cloth as there is money.
    const scale = sacks * Math.sqrt(usdc / thefts[0].usdc);
    const [half, tall] = [25 * scale, 42 * scale];
    const time = from + ((to - from) * seconds) / END;
    let best = { x: time, y: -Infinity, cost: Infinity };
    for (let roll = -loose; roll <= loose; roll += 3) {
      const x = time + roll;
      const beside = placed.filter((other) => Math.abs(other.x - x) < (other.half + half) * 0.92);
      const y = [floor - 2, ...beside.map((other) => other.y - other.tall)]
        .sort((a, b) => b - a)
        .find((y) => beside.every((o) => y <= o.y - o.tall || y - tall >= o.y));
      const cost = floor - Number(y) + Math.abs(roll) * 0.6;
      if (cost < best.cost) best = { x, y: Number(y), cost };
    }
    placed.push({ x: best.x, y: best.y, half, tall, scale });
  }
  return placed;
}

export class Night {
  /** @type {typeof SHAPES.wide} */
  shape;
  /** When the guardian wakes up, in seconds after the first theft. */
  alarm = END;
  /** Counts what was asked, so that an old animation never draws over a newer one. */
  #asked = 0;

  /**
   * @param {HTMLElement} host @param {Theft[]} thefts
   * @param {object} options
   * @param {(seconds: number) => string} options.clock
   * @param {(theft: Theft, i: number) => string} options.words about one sack
   * @param {(tx: string) => string} options.link
   * @param {(seconds: number) => void} options.onDrag when someone pulls the gate
   */
  constructor(host, thefts, { clock, words, link, onDrag }) {
    this.host = host;
    this.thefts = thefts;
    this.options = { clock, words, link, onDrag };
    this.small = matchMedia("(max-width: 760px)");
    this.small.addEventListener("change", () => {
      this.#draw();
      this.show(this.alarm);
    });
    this.#draw();
  }

  /** @param {number} seconds */
  #x = (seconds) => this.shape.from + ((this.shape.to - this.shape.from) * seconds) / END;

  /** How far the thief stands from the gate. */
  get #reach() {
    return 34 + 50 * this.shape.thief;
  }

  #draw() {
    this.#asked++;
    const { clock, words, link } = this.options;
    this.shape = SHAPES[this.small.matches ? "tall" : "wide"];
    const { width, height, floor } = this.shape;
    const places = pile(this.thefts, this.shape);
    const hours = [0, 538, 1138, 1738, 2338, 2938].filter((_, i) => !this.small.matches || i % 2);
    const each = (/** @type {string} */ figure) =>
      this.thefts
        .map((theft, i) => {
          const { x, y, scale } = places[i];
          const tilt = ((i * 37) % 13) - 6;
          return `<a href="${link(theft.tx)}" target="_blank" rel="noopener" tabindex="-1"><title>${words(theft, i)}</title><g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${tilt}) scale(${scale.toFixed(3)})">${figure}</g></a>`;
        })
        .join("");
    this.svg = document.createElementNS(SVG, "svg");
    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.append(
      group(`<clipPath id="night-inside"><rect class="inside" y="0" width="${width}" height="${height}"/></clipPath>
        ${street(this.shape)}<g class="chalk">${each(CHALK)}</g><g clip-path="url(#night-inside)">${bank(this.shape)}</g>${ground(this.shape)}
        <g class="hours">${hours.map((s) => `<path d="M${this.#x(s)} ${floor + 20} v9" stroke="${PAPER}" stroke-width="3"/><text x="${this.#x(s)}" y="${floor + 48}" text-anchor="middle">${clock(s).replace(/:\d\d /, " ")}</text>`).join("")}</g>
        <g class="sacks">${each(sack)}</g>
        <g class="cart" transform="translate(${this.small.matches ? -400 : 74} ${floor + 12}) scale(.86)">${cart}<g class="loot"></g></g>
        <g class="gate">${gate(this.shape)}</g>
        <g class="raccoon"><g class="figure">${raccoon}</g></g><g class="effects"></g>`),
    );
    this.host.replaceChildren(this.svg);
    /** @type {Record<string, SVGElement>} */
    this.part = {};
    for (const name of [
      ...["inside", "gate", "curtain", "turning", "dog", "snore", "rule"],
      ...["raccoon", "loot", "effects", "sacks"],
    ]) {
      this.part[name] = /** @type {SVGElement} */ (this.svg.querySelector(`.${name}`));
    }
    /** @type {Element[]} */
    this.sacks = [...this.part.sacks.children];
    this.#makeDraggable();
  }

  #makeDraggable() {
    const { gate } = this.part;
    const follow = (/** @type {PointerEvent} */ event) => {
      const box = /** @type {SVGSVGElement} */ (this.svg).getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width) * this.shape.width;
      const seconds = ((x - this.shape.from) / (this.shape.to - this.shape.from)) * END;
      this.options.onDrag(seconds);
    };
    gate.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      gate.setPointerCapture(event.pointerId);
      gate.addEventListener("pointermove", follow);
    });
    gate.addEventListener("lostpointercapture", () =>
      gate.removeEventListener("pointermove", follow),
    );
  }

  /** Whether someone wakes up before it is over. */
  get useful() {
    return this.alarm <= /** @type {Theft} */ (this.thefts.at(-1)).seconds;
  }

  /** What the thief had at some moment. @param {number} seconds */
  #take(seconds) {
    this.sacks.forEach((a, i) => a.classList.toggle("taken", this.thefts[i].seconds <= seconds));
    const all = this.thefts.reduce((sum, { usdc }) => sum + usdc, 0);
    const taken = this.thefts.reduce((sum, t) => sum + (t.seconds <= seconds ? t.usdc : 0), 0);
    const bags = Math.ceil((taken / all) * 8);
    if (this.part.loot.childElementCount === bags) return;
    this.part.loot.replaceChildren(
      ...Array.from({ length: bags }, (_, i) => {
        const [x, y] = [
          [-40, -8, 22, -24, 8, -40, -8, 24][i],
          [-52, -86, -120][i < 3 ? 0 : i < 5 ? 1 : 2],
        ];
        return group(`<g transform="translate(${x} ${y}) scale(.72)">${sack}</g>`);
      }),
    );
  }

  /** @param {number} x @param {number} [hop] */
  #thief(x, hop = 0) {
    const { floor, thief } = this.shape;
    this.part.raccoon.setAttribute(
      "transform",
      `translate(${x.toFixed(1)} ${(floor + 10 - hop).toFixed(1)}) scale(${thief})`,
    );
  }

  /** @param {number} closed from 0, open, to 1 */
  #curtain(closed) {
    const { floor, deck } = this.shape;
    const up = (floor - deck - 30) * (1 - closed);
    this.part.curtain.setAttribute("transform", `translate(0 ${-up.toFixed(1)})`);
    this.part.turning.setAttribute("transform", `rotate(${360 * closed})`);
  }

  /** @param {boolean} awake */
  #guardian(awake) {
    this.part.dog.classList.toggle("awake", awake);
    this.part.dog.classList.toggle("asleep", !awake);
    this.part.snore.style.display = awake ? "none" : "";
    this.part.rule.textContent = awake ? "NO DOLLARS FOR DOLLARS" : "SWAP ANYTHING";
  }

  /** @param {number} seconds */
  #place(seconds) {
    this.alarm = seconds;
    const x = this.#x(seconds);
    this.part.gate.setAttribute("transform", `translate(${x.toFixed(1)} 0)`);
    this.part.inside.setAttribute("x", x.toFixed(1));
  }

  /** Shows how the night ends when the guardian wakes up then. @param {number} seconds */
  show(seconds) {
    this.#asked++;
    this.part.effects.replaceChildren();
    // A sack that rolled a little to the left of its time is still inside.
    this.part.sacks.setAttribute("clip-path", "url(#night-inside)");
    this.part.raccoon.classList.remove("running");
    this.#place(seconds);
    this.#take(seconds);
    this.#guardian(this.useful);
    this.#curtain(this.useful ? 1 : 0);
    this.#thief(this.#x(seconds) - this.#reach);
  }

  /**
   * Plays the night until the guardian wakes up.
   * @param {number} seconds @param {(now: number) => void} onTime
   */
  async play(seconds, onTime) {
    this.show(seconds);
    const mine = ++this.#asked;
    const stale = () => mine !== this.#asked;
    this.part.sacks.removeAttribute("clip-path");
    this.#guardian(false);
    this.#curtain(0);
    this.#take(-1);
    onTime(-1);
    this.part.raccoon.classList.add("running");
    const start = this.#x(0) - 120;
    const end = this.#x(seconds) - this.#reach;
    const run = (/** @type {number} */ t) => {
      if (stale()) return;
      const x = start + (end - start) * t;
      const now =
        t === 1 ? seconds : ((x + this.#reach - this.#x(0)) / (this.#x(END) - this.#x(0))) * END;
      this.#thief(x, Math.abs(Math.sin(x / 15)) * 8);
      this.#take(now);
      onTime(now);
    };
    await animate(900 + (end - start) * 5, run, (t) => t);
    if (stale()) return;
    this.part.raccoon.classList.remove("running");
    if (!this.useful) return this.show(seconds);
    this.#guardian(true);
    await animate(260, (t) => stale() || this.#curtain(t));
    if (stale()) return;
    this.#stamp();
    await animate(420, (t) => stale() || this.#thief(end - 22 * t, Math.sin(t * Math.PI) * 34));
    await wait(2600);
    if (!stale()) this.show(seconds);
  }

  #stamp() {
    const { floor, from } = this.shape;
    const x = Math.max(from - 74, this.#x(this.alarm) - 40);
    this.part.effects.append(
      group(
        `<g transform="translate(${x} ${floor - 170}) rotate(-7)"><g class="stamp"><rect x="-112" y="-36" width="224" height="72" rx="6" fill="${PAPER}" stroke="${RED}" stroke-width="6"/><rect x="-104" y="-28" width="208" height="56" rx="3" fill="none" stroke="${RED}" stroke-width="2"/><text class="refused" y="-8" text-anchor="middle">REFUSED</text><text class="why" y="18" text-anchor="middle">SameArgument</text></g></g>`,
      ),
    );
  }
}
