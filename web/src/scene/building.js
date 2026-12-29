// @ts-check
/** The bank, cut open like a doll's house. Everything that never moves. */
import { doorSign, GOLD, INK, PAPER, polar, RED, sign } from "./draw.js";

export const WIDTH = 1200;
export const HEIGHT = 880;
/** The street goes on past the edges, for screens of other proportions. */
const SPARE = 400;

/** Where things happen, for the scene to send people to. */
export const PLACES = {
  street: 998,
  cart: 1112,
  doors: { borrow: 655, borrow_to: 800 },
  counter: 300,
  hall: 640,
  office: 385,
  crank: { x: 806, y: 292, handle: 58 },
  vaults: [286, 518, 750],
  vaultY: 768,
};

const WALL = `fill="#c9b48a" stroke="${INK}" stroke-width="4"`;

const STARS = [
  [60, 60],
  [130, 210],
  [34, 300],
  [210, 40],
  [300, 90],
  [700, 36],
  [840, 88],
  [960, 50],
  [1020, 150],
  [1150, 60],
  [1100, 230],
  [980, 300],
  [1170, 330],
  [100, 420],
  [24, 190],
  [1060, 100],
];

const sky = `
  <rect x="${-SPARE}" y="${-SPARE}" width="${WIDTH + 2 * SPARE}" height="${660 + SPARE}" fill="#1b2747"/>
  <rect x="${-SPARE}" y="210" width="${WIDTH + 2 * SPARE}" height="450" fill="#22325a"/>
  <rect x="${-SPARE}" y="400" width="${WIDTH + 2 * SPARE}" height="260" fill="#2b3f6f"/>
  <g class="stars" fill="${PAPER}">${STARS.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 ? 1.8 : 2.8}"/>`).join("")}</g>
  <g class="day">
    <rect x="${-SPARE}" width="${WIDTH + 2 * SPARE}" height="660" fill="#f2a65a"/>
    <rect x="${-SPARE}" width="${WIDTH + 2 * SPARE}" height="420" fill="#f6bf73"/>
    <rect x="${-SPARE}" y="${-SPARE}" width="${WIDTH + 2 * SPARE}" height="${230 + SPARE}" fill="#9fc3cf"/>
  </g>
  <g class="moon"><circle cx="84" cy="116" r="40" fill="#f4e6b8" stroke="${INK}" stroke-width="4"/><circle cx="70" cy="104" r="8" fill="#dccb95"/><circle cx="98" cy="126" r="11" fill="#dccb95"/><circle cx="90" cy="94" r="4" fill="#dccb95"/></g>
  <g class="sun"><circle cx="1080" cy="0" r="46" fill="${GOLD}" stroke="${INK}" stroke-width="4"/></g>
  <g class="skyline" fill="#131b33">
    <path d="M${-SPARE} 660 V500 H-90 V430 H-46 V470 H34 V430 H78 V520 H112 V400 L132 380 L152 400 V660 Z"/>
    <path d="M905 660 V450 H950 V500 H986 V420 H1010 L1024 396 L1038 420 H1062 V540 H1104 V474 H1160 V510 H1230 V440 H1290 V490 H${WIDTH + SPARE} V660 Z"/>
  </g>
  <g fill="#e9b949" opacity=".75"><rect x="48" y="450" width="9" height="13"/><rect x="122" y="430" width="9" height="13"/><rect x="1020" y="450" width="9" height="13"/><rect x="1130" y="500" width="9" height="13"/><rect x="962" y="530" width="9" height="13"/></g>`;

const ground = `
  <rect x="${-SPARE}" y="640" width="${WIDTH + 2 * SPARE}" height="${240 + SPARE}" fill="#2a2433"/>
  <path d="M0 700 Q80 690 150 704 M930 720 Q1050 704 1200 724 M0 790 Q70 800 150 786 M930 810 Q1080 826 1200 806" fill="none" stroke="#3b3347" stroke-width="10"/>
  <g fill="#473d54"><ellipse cx="60" cy="745" rx="16" ry="9"/><ellipse cx="1010" cy="765" rx="20" ry="11"/><ellipse cx="1130" cy="850" rx="15" ry="9"/><ellipse cx="96" cy="842" rx="12" ry="7"/></g>
  <path d="M1068 770 l26 -10 m-14 -4 l4 18 M40 814 h30" stroke="${PAPER}" stroke-opacity=".28" stroke-width="5" stroke-linecap="round"/>
  <rect x="${-SPARE}" y="636" width="${WIDTH + 2 * SPARE}" height="24" fill="#8f8a92" stroke="${INK}" stroke-width="4"/>
  <path d="M40 638 V658 M110 638 V658 M970 638 V658 M1050 638 V658 M1130 638 V658" stroke="${INK}" stroke-width="3"/>`;

const lamp = `
  <path d="M1164 636 V420" stroke="${INK}" stroke-width="14"/><path d="M1164 636 V420" stroke="#4a5268" stroke-width="7"/>
  <rect x="1150" y="622" width="28" height="14" rx="3" fill="#4a5268" stroke="${INK}" stroke-width="3.5"/>
  <path class="glow" d="M1146 420 L1030 636 H1298 L1182 420 Z" fill="#f8dc8a" opacity=".2"/>
  <path d="M1142 420 L1150 384 H1178 L1186 420 Z" fill="#f8dc8a" stroke="${INK}" stroke-width="4"/><path d="M1144 384 L1164 366 L1184 384 Z" fill="#4a5268" stroke="${INK}" stroke-width="4"/>`;

const shell = `
  <path d="M124 176 L535 42 L946 176 Z" ${WALL}/><path d="M184 164 L535 62 L886 164 Z" fill="#ab946a" stroke="${INK}" stroke-width="3"/>
  <rect x="112" y="170" width="846" height="28" rx="3" ${WALL}/>
  <rect x="146" y="198" width="778" height="674" ${WALL}/>
  <text class="name" x="535" y="192" text-anchor="middle">THE ALWAYS OPEN BANK</text>
  <g class="clock"><circle cx="535" cy="118" r="37" fill="${PAPER}" stroke="${INK}" stroke-width="5"/>
    <path d="${[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((a) => `M${polar(535, 118, 28, a)} L${polar(535, 118, 32, a)}`).join(" ")}" stroke="${INK}" stroke-width="3"/>
    <path class="hour" d="M535 118 V101" stroke="${INK}" stroke-width="6" stroke-linecap="round"/><path class="minute" d="M535 118 V92" stroke="${INK}" stroke-width="3.5" stroke-linecap="round"/><circle cx="535" cy="118" r="4" fill="${RED}"/></g>`;

const stripes = (
  /** @type {number} */ from,
  /** @type {number} */ to,
  /** @type {number} */ y,
  /** @type {number} */ h,
  /** @type {string} */ color,
) => {
  let d = "";
  for (let x = from + 14; x < to; x += 28) d += `M${x} ${y} v${h} `;
  return `<path d="${d}" stroke="${color}" stroke-width="10"/>`;
};

const boardRoom = `
  <g><rect x="164" y="198" width="332" height="190" fill="#46587a"/>${stripes(164, 496, 198, 190, "#4f6388")}
  <rect x="164" y="372" width="332" height="16" fill="#6b4428" stroke="${INK}" stroke-width="3"/>
  <path d="M202 372 Q322 356 452 372 Z" fill="#8a3f5c" stroke="${INK}" stroke-width="3"/>
  ${sign(330, 222, 128, "SIGNERS")}
  <g transform="translate(330 372)"><path d="M-30 0 V-8 M30 0 V-8" stroke="${INK}" stroke-width="7"/><rect x="-38" y="-20" width="76" height="12" rx="3" fill="#8a5a34" stroke="${INK}" stroke-width="3.5"/>
    <g class="hourglass" transform="translate(0 -20)"><path d="M-17 -50 H17 V-46 Q15 -32 4 -26 Q15 -20 17 -6 V-2 H-17 V-6 Q-15 -20 -4 -26 Q-15 -32 -17 -46 Z" fill="#cfe0e4" stroke="${INK}" stroke-width="3"/><path class="sand-top" d="M-13 -42 H13 Q11 -33 0 -27 Q-11 -33 -13 -42 Z" fill="${GOLD}"/><path class="sand-bottom" d="M-14 -4 Q-10 -15 0 -16 Q10 -15 14 -4 Z" fill="${GOLD}"/><path d="M-21 -51 H21 M-21 -1 H21" stroke="${INK}" stroke-width="7" stroke-linecap="round"/></g></g></g>`;

const office = `
  <g><rect x="512" y="198" width="396" height="190" fill="#b5693a"/><rect x="512" y="318" width="396" height="70" fill="#93512b"/><path d="M512 318 H908" stroke="${INK}" stroke-width="3"/>
  <path d="M560 326 V372 M620 326 V372 M680 326 V372 M740 326 V372 M860 326 V372" stroke="${INK}" stroke-opacity=".25" stroke-width="4"/>
  <rect x="512" y="372" width="396" height="16" fill="#6b4428" stroke="${INK}" stroke-width="3"/>
  ${sign(590, 222, 128, "GUARDIAN")}
  <g transform="translate(588 372)"><path d="M-48 0 V-46 M48 0 V-46" stroke="${INK}" stroke-width="10"/><rect x="-60" y="-58" width="120" height="14" rx="3" fill="#8a5a34" stroke="${INK}" stroke-width="3.5"/>
    ${[-40, 0, 40].map((x) => `<g class="screen" transform="translate(${x} -78)"><rect x="-18" y="-15" width="36" height="28" rx="4" fill="#2b3450" stroke="${INK}" stroke-width="3"/><rect class="bar" x="-12" y="-9" width="24" height="16" fill="#7fd1a8"/><path d="M-6 13 L-8 20 H8 L6 13" fill="#2b3450" stroke="${INK}" stroke-width="2.5"/></g>`).join("")}
  </g>
  <g transform="translate(871 222)"><rect x="-32" y="-17" width="64" height="34" fill="${PAPER}" stroke="${INK}" stroke-width="3"/><text class="tiny" text-anchor="middle" y="-3">ONE WAY</text><text class="tiny" text-anchor="middle" y="10">ONLY</text></g></g>`;

/** @param {number} x @param {string} title @param {string} fn */
const loanDoor = (x, title, fn) => `
  <g><rect x="${x - 58}" y="452" width="116" height="174" fill="#6b4428" stroke="${INK}" stroke-width="4"/><rect x="${x - 46}" y="466" width="92" height="160" fill="#20283f"/>
  <path d="M${x - 46} 626 L${x - 20} 590 H${x + 20} L${x + 46} 626 Z" fill="#33405f"/>
  <g class="gold-pile" transform="translate(${x} 612)"><path d="M-30 0 Q0 -30 30 0 Z" fill="${GOLD}" stroke="${INK}" stroke-width="3"/></g>
  ${doorSign(x, 134, title, fn)}</g>`;

const hall = `
  <g><rect x="164" y="404" width="744" height="236" fill="#dfbf7c"/><rect x="164" y="540" width="744" height="100" fill="#2d6a68"/><path d="M164 540 H908" stroke="${INK}" stroke-width="3.5"/>
  <path d="M200 552 V622 M440 552 V622 M500 552 V622 M560 552 V622 M890 552 V622" stroke="${INK}" stroke-opacity=".25" stroke-width="4"/>
  <rect x="164" y="624" width="744" height="16" fill="#6b4428" stroke="${INK}" stroke-width="3"/>
  <path d="M500 404 V424" stroke="${INK}" stroke-width="4"/><path d="M470 440 Q500 408 530 440 Z" fill="#2d6a68" stroke="${INK}" stroke-width="3.5"/><path class="glow" d="M474 440 L404 624 H596 L526 440 Z" fill="#fff3c4" opacity=".24"/>
  <g><path d="M206 626 V452 Q286 424 366 452 V626 Z" fill="#6b4428" stroke="${INK}" stroke-width="4"/><path d="M222 548 V470 Q286 448 350 470 V548 Z" fill="#20283f" stroke="${INK}" stroke-width="3"/>
    <path d="M246 548 V464 M270 548 V459 M302 548 V459 M326 548 V464" stroke="${GOLD}" stroke-width="4"/>
    <rect x="192" y="546" width="188" height="16" rx="3" fill="${PAPER}" stroke="${INK}" stroke-width="4"/>
    ${doorSign(286, 168, "WITHDRAWALS", "withdraw")}
    <g transform="translate(286 594)"><rect x="-66" y="-19" width="132" height="38" rx="4" fill="${GOLD}" stroke="${INK}" stroke-width="3"/><text class="plate" text-anchor="middle" y="-3">NOBODY CAN</text><text class="plate" text-anchor="middle" y="12">CLOSE THIS</text></g></g>
  ${loanDoor(655, "LOANS", "borrow")}${loanDoor(800, "FOR A FRIEND", "borrow_to")}
  <path d="M906 480 H926 V640 H906 Z" fill="#20283f"/><path d="M904 478 H928" stroke="${INK}" stroke-width="6"/></g>`;

const basement = `
  <g><rect x="164" y="664" width="744" height="192" fill="#37475f"/>
  <path d="M164 712 H908 M164 760 H908 M164 808 H908 M210 664 V712 M330 664 V712 M450 664 V712 M600 664 V712 M720 664 V712 M850 664 V712 M180 712 V760 M390 712 V760 M660 712 V760 M890 712 V760 M210 760 V808 M420 760 V808 M640 760 V808 M880 760 V808" stroke="#2c394f" stroke-width="4"/>
  <rect x="164" y="840" width="744" height="16" fill="#232d42" stroke="${INK}" stroke-width="3"/>
  <path d="M286 640 V660 M655 640 V660 M800 640 V660" stroke="${INK}" stroke-width="20"/></g>`;

/** The money pipe, in the floor between the hall and the vaults. */
const pipe = `
  <g fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M286 630 V652 H800 V630 M655 652 V630 ${PLACES.vaults.map((x) => `M${x} 652 V704`).join(" ")}" stroke="${INK}" stroke-width="19"/>
  <path d="M286 630 V652 H800 V630 M655 652 V630 ${PLACES.vaults.map((x) => `M${x} 652 V704`).join(" ")}" stroke="#8fb4bd" stroke-width="11"/><path d="M290 649 H796" stroke="#d3e6e8" stroke-width="3"/></g>`;

/** @param {number} x @param {number} i */
const vault = (x, i) => `
  <g class="vault" data-vault="${i}" transform="translate(${x} ${PLACES.vaultY})">
    <circle r="66" fill="#8793a8" stroke="${INK}" stroke-width="5"/>
    <g fill="#5d6a80" stroke="${INK}" stroke-width="2.5">${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<circle cx="${polar(0, 0, 56, a).split(" ")[0]}" cy="${polar(0, 0, 56, a).split(" ")[1]}" r="5"/>`).join("")}</g>
    <circle r="46" fill="#1c2438" stroke="${INK}" stroke-width="4"/>
    <g clip-path="url(#porthole)"><g class="level"><rect x="-50" y="-46" width="100" height="100" fill="${GOLD}"/><path d="M-50 -46 q8 -9 16 0 t16 0 t16 0 t16 0 t16 0 t16 0 t16 0 V-38 H-50 Z" fill="#ffd566"/>
      <path d="M-38 -20 h14 M-8 -26 h14 M20 -14 h14 M-28 0 h14 M6 -4 h14 M-6 18 h14 M-40 24 h14 M22 14 h14" stroke="#c98a12" stroke-width="5" stroke-linecap="round"/></g></g>
    <circle r="46" fill="none" stroke="${INK}" stroke-width="4"/><path d="M-30 -24 Q-22 -36 -8 -38" fill="none" stroke="#fff" stroke-opacity=".7" stroke-width="5" stroke-linecap="round"/>
    <g class="tag" transform="translate(0 56)"><rect x="-62" y="-15" width="124" height="30" rx="4" fill="${PAPER}" stroke="${INK}" stroke-width="3"/><text class="balance" y="6" text-anchor="middle"></text></g>
    <g class="plate-code" transform="translate(80 -34)"><rect x="-1" y="-22" width="62" height="44" rx="4" fill="#d8c9a3" stroke="${INK}" stroke-width="3"/><text class="tiny" x="30" y="-7" text-anchor="middle">CODE</text><text class="hash" x="30" y="12" text-anchor="middle"></text></g>
    <g class="cap" transform="translate(80 18)"><rect x="-1" y="-22" width="62" height="44" rx="4" fill="${RED}" stroke="${INK}" stroke-width="3"/><text class="tiny light" x="30" y="-7" text-anchor="middle">LEFT</text><text class="left light" x="30" y="12" text-anchor="middle"></text></g>
    <text class="number" x="-70" y="-44" text-anchor="middle">${i + 1}</text>
  </g>`;

export const building = `
  <defs><clipPath id="porthole"><circle r="46"/></clipPath>
    ${Object.entries(PLACES.doors)
      .map(
        ([name, x]) =>
          `<clipPath id="door-${name}"><rect x="${x - 46}" y="466" width="92" height="160"/></clipPath>`,
      )
      .join("")}</defs>
  ${sky}${ground}${shell}${boardRoom}${office}${hall}${basement}${pipe}${PLACES.vaults.map(vault).join("")}${lamp}`;

/** The metal curtain of one loan door. @param {string} name */
export const shutter = (name) => {
  const x = PLACES.doors[/** @type {"borrow"} */ (name)];
  let slats = "";
  for (let y = 0; y < 160; y += 16) slats += `M${x - 46} ${466 + y} h92 `;
  return `<g clip-path="url(#door-${name})"><g class="shutter ${name}"><rect x="${x - 46}" y="466" width="92" height="160" fill="#9aa5b8"/><path d="${slats}" stroke="#66738a" stroke-width="4"/><rect x="${x - 46}" y="612" width="92" height="14" fill="${RED}" stroke="${INK}" stroke-width="3"/></g></g>
  <rect x="${x - 46}" y="466" width="92" height="160" fill="none" stroke="${INK}" stroke-width="3.5"/>`;
};
