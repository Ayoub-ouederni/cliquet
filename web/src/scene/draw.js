// @ts-check
/** Colours and small shapes shared by the whole drawing. */

export const INK = "#151a2b";
export const PAPER = "#f7efdc";
export const RED = "#c8321f";
export const GOLD = "#f0b429";
export const GOLD_DARK = "#c98a12";

export const SVG = "http://www.w3.org/2000/svg";

/** @param {string} markup @returns {SVGGElement} */
export function group(markup) {
  const g = document.createElementNS(SVG, "g");
  g.innerHTML = markup;
  return g;
}

/** Points of a circle, as `x y`. @param {number} cx @param {number} cy @param {number} r @param {number} degrees */
export function polar(cx, cy, r, degrees) {
  const a = (degrees * Math.PI) / 180;
  return `${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`;
}

/** A sign with a text in the middle. @param {number} x @param {number} y @param {number} w @param {string} text @param {string} [cls] */
export function sign(x, y, w, text, cls = "") {
  return `<g class="sign ${cls}">
    <rect x="${x - w / 2}" y="${y - 15}" width="${w}" height="30" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="3"/>
    <text x="${x}" y="${y + 6}" text-anchor="middle">${text}</text>
  </g>`;
}

/** The sign over a door: what it is, and the function behind it. @param {number} x @param {number} w @param {string} title @param {string} fn */
export function doorSign(x, w, title, fn) {
  return `<g class="sign">
    <rect x="${x - w / 2}" y="410" width="${w}" height="44" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="3"/>
    <text x="${x}" y="429" text-anchor="middle">${title}</text><text class="code" x="${x}" y="446" text-anchor="middle">${fn}()</text>
  </g>`;
}

/** The toothed wheel. Its teeth lean, so it can only turn one way. @param {number} teeth @param {number} outer @param {number} inner */
export function ratchet(teeth, outer, inner) {
  const step = 360 / teeth;
  let d = "";
  for (let i = 0; i < teeth; i++) {
    const at = i * step;
    d += `${i ? "L" : "M"}${polar(0, 0, inner, at)} L${polar(0, 0, outer, at + step * 0.92)} `;
  }
  return `${d}Z`;
}
