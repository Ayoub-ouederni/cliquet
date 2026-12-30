// @ts-check
/** The part of JSON Schema our tools are described with. */

/** @type {Record<string, (value: any) => boolean>} */
const IS = {
  object: (value) => value !== null && typeof value === "object" && !Array.isArray(value),
  array: Array.isArray,
  string: (value) => typeof value === "string",
  integer: Number.isSafeInteger,
  boolean: (value) => typeof value === "boolean",
};

/**
 * What is wrong with a value, in words, or null.
 * @param {any} schema @param {any} value @param {string} [at]
 * @returns {string | null}
 */
export function wrong(schema, value, at = "") {
  const it = at || "The arguments";
  if (!IS[schema.type](value)) return `${it} should be of type ${schema.type}.`;
  if (schema.enum && !schema.enum.includes(value))
    return `${it} should be one of ${schema.enum.join(", ")}.`;
  if (schema.pattern && !new RegExp(schema.pattern).test(value))
    return `${it} does not look right. ${schema.description ?? `It should match ${schema.pattern}.`}`;
  if (value < schema.minimum || value > schema.maximum)
    return `${it} should be from ${schema.minimum} to ${schema.maximum}.`;
  if (value.length < schema.minItems || value.length > schema.maxItems)
    return `${it} should hold from ${schema.minItems ?? 0} to ${schema.maxItems} items.`;
  if (schema.type === "array") {
    for (const [i, item] of value.entries()) {
      const problem = wrong(schema.items, item, `${at}[${i}]`);
      if (problem) return problem;
    }
  }
  if (!schema.properties) return null;
  for (const name of schema.required ?? [])
    if (!Object.hasOwn(value, name)) return `${at ? `${at}.` : ""}${name} is missing.`;
  for (const [name, item] of Object.entries(value)) {
    const path = at ? `${at}.${name}` : name;
    if (!Object.hasOwn(schema.properties, name)) return `There is no ${path} here.`;
    const problem = wrong(schema.properties[name], item, path);
    if (problem) return problem;
  }
  return null;
}
