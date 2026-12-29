// @ts-check
/** What the numbers contracts answer with mean, in words. */

/**
 * The errors of the guards themselves. Cliquet adds them to the code, so they
 * are not in the interface of the contract that answers.
 * @type {Record<number, { name: string, meaning: string }>}
 */
export const GUARD_ERRORS = {
  9001: { name: "DoorClosed", meaning: "A guardian closed this function." },
  9002: {
    name: "UnreadableAmount",
    meaning: "The guard could not read this amount as a number it can count.",
  },
  9003: { name: "CapReached", meaning: "This would go over the total a guardian allowed." },
};

/**
 * Names an error number, from the guards or from the contract's own interface.
 * @param {number | null} code
 * @param {import("@stellar/stellar-sdk").contract.Spec} spec
 */
export function explain(code, spec) {
  if (code === null) return null;
  if (GUARD_ERRORS[code]) return GUARD_ERRORS[code];
  const found = spec.errorCases().find((c) => c.value === code);
  if (!found) return null;
  const doc = String(found.doc).replace(/\s+/g, " ").trim();
  return { name: String(found.name), meaning: doc };
}
