// @ts-check
/** The few lines that replace a framework. */

/** @typedef {Node | string | number | null | false | undefined | (Node | string)[]} Child */

/**
 * Makes an element. Properties that start with `on` are listeners.
 * @template {keyof HTMLElementTagNameMap} T
 * @param {T} tag @param {Record<string, any> | null} [props] @param {...(Child | Child[])} children
 * @returns {HTMLElementTagNameMap[T]}
 */
export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (name.startsWith("on")) element.addEventListener(name.slice(2), value);
    else if (name in element && name !== "list") /** @type {any} */ (element)[name] = value;
    else element.setAttribute(name, value);
  }
  if (children.length > 0) fill(element, ...children);
  return element;
}

/** Replaces what an element contains. @param {Element} element @param {...(Child | Child[])} children */
export function fill(element, ...children) {
  const kept = children.flat(2).filter((c) => c !== null && c !== false && c !== undefined);
  element.replaceChildren(.../** @type {(Node | string)[]} */ (kept));
}

/** @param {string} selector @returns {any} */
export const $ = (selector) => document.querySelector(selector);

/** @param {string} long such as a hash @param {number} [head] @param {number} [tail] */
export const short = (long, head = 6, tail = 4) => `${long.slice(0, head)}…${long.slice(-tail)}`;

/** A link that opens apart, or plain text when there is nowhere to go. @param {string | null} href @param {string} text */
export function link(href, text) {
  if (!href) return h("span", { className: "hash" }, text);
  return h("a", { href, target: "_blank", rel: "noopener", className: "hash" }, text);
}

/** @param {number} n */
export const count = (n) => n.toLocaleString("en-US");
