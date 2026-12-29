// @ts-check
/**
 * Everyone at the bank at 3 a.m. Each figure stands on (0, 0) and has parts
 * that `scene.js` moves by class name.
 */
import { GOLD, GOLD_DARK, INK, PAPER, ratchet, RED } from "./draw.js";

const LINE = `stroke="${INK}" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"`;

export const sack = `<g class="sack">
  <path d="M-22 0 Q-32 -30 -10 -42 L-14 -54 Q0 -48 14 -54 L10 -42 Q32 -30 22 0 Z" fill="#c9a46a" ${LINE}/>
  <path d="M-11 -42 Q0 -37 11 -42" fill="none" ${LINE}/>
  <circle cy="-20" r="9" fill="${GOLD}" stroke="${INK}" stroke-width="2.5"/>
  <path d="M-3 -24 L3 -16 M3 -24 L-3 -16" stroke="${INK}" stroke-width="2.2"/>
</g>`;

/** Facing right. */
export const raccoon = `
  <g class="tail">
    <path d="M-20 -34 Q-52 -30 -66 -58 Q-72 -76 -62 -88" fill="none" stroke="${INK}" stroke-width="33" stroke-linecap="round"/>
    <path d="M-20 -34 Q-52 -30 -66 -58 Q-72 -76 -62 -88" fill="none" stroke="#8b93a7" stroke-width="26" stroke-linecap="round"/>
    <path d="M-20 -34 Q-52 -30 -66 -58 Q-72 -76 -62 -88" fill="none" stroke="#343a50" stroke-width="26" stroke-dasharray="10 12" stroke-dashoffset="-14"/>
  </g>
  <g class="leg far"><path d="M-10 -28 L-12 -6 Q-12 0 -4 0 L6 0" fill="none" stroke="${INK}" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/><path d="M-10 -28 L-12 -6 Q-12 0 -4 0 L6 0" fill="none" stroke="#343a50" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></g>
  <g class="leg near"><path d="M10 -28 L10 -6 Q10 0 18 0 L27 0" fill="none" stroke="${INK}" stroke-width="17" stroke-linecap="round" stroke-linejoin="round"/><path d="M10 -28 L10 -6 Q10 0 18 0 L27 0" fill="none" stroke="#343a50" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/></g>
  <path d="M-28 -34 Q-34 -84 0 -88 Q32 -84 28 -34 Q26 -20 0 -20 Q-26 -20 -28 -34 Z" fill="${PAPER}" ${LINE}/>
  <path d="M-29 -46 H29 M-29 -60 H29 M-24 -74 H25 M-26 -32 H26" stroke="#2c4270" stroke-width="6.5"/>
  <path d="M-28 -34 Q-34 -84 0 -88 Q32 -84 28 -34 Q26 -20 0 -20 Q-26 -20 -28 -34 Z" fill="none" ${LINE}/>
  <g class="carried" transform="translate(-26 -52) rotate(-18) scale(1.05)">${sack}</g>
  <g class="arm"><path d="M4 -72 Q24 -62 34 -50" fill="none" stroke="${INK}" stroke-width="17" stroke-linecap="round"/><path d="M4 -72 Q24 -62 34 -50" fill="none" stroke="#6f778c" stroke-width="10" stroke-linecap="round"/></g>
  <g class="head" transform="translate(8 -112)">
    <path d="M-38 -10 Q-46 -46 -32 -48 Q-16 -46 -8 -28 Z" fill="#8b93a7" ${LINE}/><path d="M-32 -18 Q-36 -38 -30 -39 Q-22 -38 -16 -28 Z" fill="#343a50"/>
    <path d="M38 -10 Q46 -46 32 -48 Q16 -46 8 -28 Z" fill="#8b93a7" ${LINE}/><path d="M32 -18 Q36 -38 30 -39 Q22 -38 16 -28 Z" fill="#343a50"/>
    <path d="M-42 0 Q-40 -32 0 -33 Q40 -32 42 0 L54 6 L43 11 L48 20 L36 19 Q24 34 0 35 Q-24 34 -36 19 L-48 20 L-43 11 L-54 6 Z" fill="#8b93a7" ${LINE}/>
    <path d="M-39 -5 Q-22 -24 -5 -12 L0 -30 L5 -12 Q22 -24 39 -5 Q44 12 22 14 L0 8 L-22 14 Q-44 12 -39 -5 Z" fill="${PAPER}"/>
    <path d="M-36 2 Q-24 -13 -7 -4 Q-6 10 -20 13 Q-36 14 -36 2 Z M36 2 Q24 -13 7 -4 Q6 10 20 13 Q36 14 36 2 Z" fill="#262b3f"/>
    <ellipse cy="21" rx="17" ry="12" fill="${PAPER}"/>
    <g class="eyes"><circle cx="-18" cy="2" r="6" fill="#fff"/><circle cx="18" cy="2" r="6" fill="#fff"/><g class="pupils"><circle cx="-16" cy="2.5" r="3.4" fill="${INK}"/><circle cx="20" cy="2.5" r="3.4" fill="${INK}"/></g></g>
    <ellipse cy="14" rx="6.5" ry="5" fill="${INK}"/>
    <path class="mouth" d="M-9 24 Q0 31 9 24" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>
  </g>`;

/** The night guard. His right arm is drawn by the scene, as it follows the crank. */
export const dog = `
  <path d="M-26 -4 L-22 -54 H22 L26 -4 Q14 2 4 -4 L0 -34 L-4 -4 Q-14 2 -26 -4 Z" fill="#23355c" ${LINE}/>
  <path d="M-32 -2 Q-34 -12 -20 -12 H-3 V-1 Z M32 -2 Q34 -12 20 -12 H3 V-1 Z" fill="${INK}" ${LINE}/>
  <path d="M-34 -52 Q-38 -112 0 -114 Q38 -112 34 -52 Q18 -46 0 -46 Q-18 -46 -34 -52 Z" fill="#31497c" ${LINE}/>
  <path d="M-34 -64 Q0 -56 34 -64" fill="none" stroke="${INK}" stroke-width="9"/><rect x="-8" y="-67" width="16" height="12" rx="2" fill="${GOLD}" stroke="${INK}" stroke-width="2.5"/>
  <circle cx="0" cy="-94" r="3" fill="${GOLD}"/><circle cx="0" cy="-80" r="3" fill="${GOLD}"/>
  <path d="M-26 -100 Q-46 -84 -40 -56" fill="none" stroke="${INK}" stroke-width="20" stroke-linecap="round"/><path d="M-26 -100 Q-46 -84 -40 -56" fill="none" stroke="#31497c" stroke-width="13" stroke-linecap="round"/><circle cx="-40" cy="-52" r="9" fill="#b9824f" ${LINE}/>
  <g class="head" transform="translate(0 -138)">
    <path d="M-28 -20 Q28 -34 28 -20 L30 14 Q22 34 0 34 Q-22 34 -30 14 Z" fill="#b9824f" ${LINE}/>
    <path d="M-12 -26 Q0 -10 -4 6 H4 Q0 -10 12 -26 Z" fill="#a06b3c"/>
    <g class="awake-eyes"><ellipse cx="-14" cy="-6" rx="7" ry="7.5" fill="#fff"/><ellipse cx="14" cy="-6" rx="7" ry="7.5" fill="#fff"/><circle cx="-12" cy="-5" r="3.6" fill="${INK}"/><circle cx="16" cy="-5" r="3.6" fill="${INK}"/><path d="M-22 4 Q-14 9 -7 4 M22 4 Q14 9 7 4" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/></g>
    <g class="asleep-eyes"><path d="M-21 -4 Q-14 2 -7 -4 M21 -4 Q14 2 7 -4" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round"/></g>
    <g class="mask"><path d="M-34 -14 Q-16 -20 0 -12 Q16 -20 34 -14 Q34 6 18 7 Q6 6 0 -2 Q-6 6 -18 7 Q-34 6 -34 -14 Z" fill="${INK}"/><path d="M-34 -10 L-50 -18 L-46 -4 Z" fill="${INK}"/><path d="M-21 -9 L-7 -4 Q-14 2 -21 -9 Z M21 -9 L7 -4 Q14 2 21 -9 Z" fill="#fff"/><circle cx="-12" cy="-4.5" r="2.4" fill="${INK}"/><circle cx="12" cy="-4.5" r="2.4" fill="${INK}"/></g>
    <path d="M-27 14 Q-30 38 -12 38 Q-2 38 0 28 Q2 38 12 38 Q30 38 27 14 Q14 4 0 5 Q-14 4 -27 14 Z" fill="#dcb283" ${LINE}/>
    <ellipse cy="11" rx="11" ry="8" fill="${INK}"/><ellipse cx="-3" cy="8.5" rx="3" ry="2" fill="#5b6178"/>
    <path d="M-27 -22 Q-56 -14 -53 26 Q-48 46 -35 36 Q-26 12 -24 -12 Z M27 -22 Q56 -14 53 26 Q48 46 35 36 Q26 12 24 -12 Z" fill="#7a4b2a" ${LINE}/>
    <path d="M-32 -22 Q-36 -50 0 -52 Q36 -50 32 -22 Q0 -32 -32 -22 Z" fill="#31497c" ${LINE}/>
    <path d="M-36 -20 Q0 -36 36 -20 Q20 -14 0 -16 Q-20 -14 -36 -20 Z" fill="${INK}"/>
    <path d="M0 -46 l3 6 6.5 .8 -4.8 4.4 1.3 6.4 -6 -3.2 -6 3.2 1.3 -6.4 -4.8 -4.4 6.5 -.8 Z" fill="${GOLD}"/>
  </g>`;

/** A customer, facing left. */
export const hen = `
  <path d="M-6 -16 V0 M-14 0 H2 M14 -16 V0 M6 0 H22" fill="none" stroke="#d9822b" stroke-width="5" stroke-linecap="round"/>
  <path d="M36 -28 Q58 -46 56 -92 Q46 -76 36 -78 Q38 -64 20 -64 Q0 -64 -8 -86 Q-10 -116 -32 -118 Q-54 -116 -52 -92 Q-52 -66 -42 -44 Q-32 -14 0 -13 Q24 -13 36 -28 Z" fill="#f4e8cf" ${LINE}/>
  <path d="M-44 -114 Q-50 -130 -40 -128 Q-38 -140 -29 -131 Q-20 -138 -19 -126 Q-10 -124 -18 -112 Q-30 -120 -44 -114 Z" fill="${RED}" ${LINE}/>
  <path d="M-52 -100 L-70 -92 L-51 -86 Z" fill="#e8942f" ${LINE}/>
  <path d="M-52 -84 Q-60 -72 -50 -68 Q-42 -72 -45 -84 Z" fill="${RED}" ${LINE}/>
  <circle cx="-38" cy="-98" r="10" fill="#fff" stroke="${INK}" stroke-width="3"/><circle class="eye" cx="-40" cy="-98" r="3.6" fill="${INK}"/><path d="M-28 -98 L-14 -102" stroke="${INK}" stroke-width="3"/>
  <path d="M-14 -62 Q-18 -30 10 -28 Q34 -30 32 -52 Q18 -46 8 -52 Q-2 -48 -14 -62 Z" fill="#e2cda2" ${LINE}/>
  <g class="bag"><path d="M-22 -34 Q-16 -54 -8 -34" fill="none" ${LINE}/><path d="M-30 -36 H0 L4 -12 H-34 Z" fill="#8a3f5c" ${LINE}/><rect x="-19" y="-38" width="9" height="7" rx="2" fill="${GOLD}" stroke="${INK}" stroke-width="2"/></g>`;

/** One of the two signers, in an armchair. @param {string} name @param {string} chair colour @param {string} cap colour */
export function tortoise(name, chair, cap) {
  return `<g class="${name}">
  <path d="M-52 0 V-84 Q-50 -116 0 -116 Q50 -116 52 -84 V0 Z" fill="${chair}" ${LINE}/>
  <path d="M-44 -76 Q-40 -106 0 -106 Q40 -106 44 -76" fill="none" stroke="${INK}" stroke-opacity=".35" stroke-width="3"/>
  <path d="M-40 0 Q-46 -66 0 -68 Q46 -66 40 0 Z" fill="#66763f" ${LINE}/>
  <path d="M-27 0 Q-30 -54 0 -56 Q30 -54 27 0 Z" fill="#d6c58b" ${LINE}/><path d="M-27 -20 H27 M-28 -38 H28 M0 -56 V0" stroke="${INK}" stroke-opacity=".45" stroke-width="2.5"/>
  <g class="nod"><path d="M-11 -54 L-9 -78 H9 L11 -54 Z" fill="#a7a964" ${LINE}/>
    <path d="M-23 -86 Q-23 -108 0 -108 Q23 -108 23 -86 Q22 -68 0 -68 Q-22 -68 -23 -86 Z" fill="#a7a964" ${LINE}/>
    <path d="M-15 -76 Q0 -70 15 -76" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/>
    <g class="asleep-eyes"><path d="M-16 -88 Q-10 -83 -5 -88 M16 -88 Q10 -83 5 -88" fill="none" stroke="${INK}" stroke-width="2.8" stroke-linecap="round"/></g>
    <g class="awake-eyes"><circle cx="-10" cy="-88" r="5.5" fill="#fff" stroke="${INK}" stroke-width="2"/><circle cx="10" cy="-88" r="5.5" fill="#fff" stroke="${INK}" stroke-width="2"/><circle cx="-9" cy="-88" r="2.6" fill="${INK}"/><circle cx="11" cy="-88" r="2.6" fill="${INK}"/></g>
    <path d="M-25 -95 Q-20 -124 6 -126 Q34 -126 44 -96 Q26 -108 24 -95 Q0 -104 -25 -95 Z" fill="${cap}" ${LINE}/><path d="M-26 -94 Q0 -104 26 -94" fill="none" stroke="${PAPER}" stroke-width="8" stroke-linecap="round"/><circle cx="45" cy="-94" r="7.5" fill="${PAPER}" stroke="${INK}" stroke-width="3"/>
  </g>
  <path d="M-60 0 V-40 Q-58 -52 -46 -52 Q-34 -52 -34 -40 V0 Z M60 0 V-40 Q58 -52 46 -52 Q34 -52 34 -40 V0 Z" fill="${chair}" ${LINE}/>
  <path d="M-46 0 v7 M46 0 v7" stroke="${INK}" stroke-width="8"/>
  <g class="key" transform="translate(46 -56)"><path d="M0 0 V-34" stroke="${INK}" stroke-width="11"/><path d="M0 0 V-34 M0 -26 H11 M0 -17 H8" stroke="${GOLD}" stroke-width="5"/><circle cy="-42" r="11" fill="none" stroke="${INK}" stroke-width="11"/><circle cy="-42" r="11" fill="none" stroke="${GOLD}" stroke-width="5"/><circle cy="4" r="8.5" fill="#a7a964" ${LINE}/></g>
</g>`;
}

/** The crank's wheel, without its crank. */
const wheel = `<path d="${ratchet(14, 52, 40)}" fill="#aab4c5" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/><circle r="23" fill="#8793a8" stroke="${INK}" stroke-width="3.5"/><circle r="9" fill="${GOLD}" stroke="${INK}" stroke-width="3.5"/>`;

/** The getaway. */
export const cart = `
  <path d="M-58 -34 H40 L54 -70" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M-62 -54 H38 L30 -24 H-52 Z" fill="#7a4b2a" ${LINE}/><path d="M-59 -44 H35 M-55 -34 H33" stroke="${INK}" stroke-opacity=".5" stroke-width="2.5"/>
  <circle cx="-28" cy="-12" r="13" fill="#4a5268" ${LINE}/><circle cx="14" cy="-12" r="13" fill="#4a5268" ${LINE}/><circle cx="-28" cy="-12" r="3.5" fill="${GOLD_DARK}"/><circle cx="14" cy="-12" r="3.5" fill="${GOLD_DARK}"/>`;

const VAULT = `<circle r="58" fill="#8793a8" stroke="${INK}" stroke-width="5"/><circle r="40" fill="${GOLD}" stroke="${INK}" stroke-width="5"/><path d="M-40 0 A40 40 0 0 1 40 0 q-10 -9 -20 0 t-20 0 t-20 0 t-20 0 Z" fill="#1c2438"/>`;

/** Everyone's face, for the panel. @type {Record<string, [string, string]>} */
const FACES = {
  raccoon: ["-52 -172 120 120", raccoon],
  dog: ["-62 -198 124 124", `<g class="dog awake">${dog}</g>`],
  rogue: ["-62 -198 124 124", `<g class="dog rogue">${dog}</g>`],
  hen: ["-82 -146 96 96", hen],
  wheel: ["-62 -62 124 124", wheel],
  vault: ["-72 -72 144 144", VAULT],
  tortoise: [
    "-50 -134 104 104",
    `<g class="signer-a awake">${tortoise("one", "#7d3b52", "#c8583a")}</g>`,
  ],
};

/** @param {string} who */
export function portrait(who) {
  const [box, figure] = FACES[who];
  return `<svg viewBox="${box}" aria-hidden="true">${figure}</svg>`;
}
