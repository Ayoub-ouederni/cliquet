// @ts-check
/** How things move, and how they stay still for those who prefer that. */

const calm = matchMedia("(prefers-reduced-motion: reduce)");

/** Time to read something. @param {number} ms */
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** Time between two moves, when things move. @param {number} ms */
export const beat = (ms) => wait(calm.matches ? 0 : ms);

/** @param {number} t */
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * Runs `draw` with a number going from 0 to 1.
 * @param {number} ms @param {(t: number) => void} draw @param {(t: number) => number} [pace]
 * @returns {Promise<void>}
 */
export function animate(ms, draw, pace = ease) {
  if (ms === 0 || calm.matches || document.hidden) {
    draw(1);
    return Promise.resolve();
  }
  return new Promise((done) => {
    const start = performance.now();
    const step = (/** @type {number} */ now) => {
      const t = Math.min(1, Math.max(0, (now - start) / ms));
      draw(pace(t));
      if (t < 1) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });
}
