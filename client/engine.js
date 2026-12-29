// @ts-check
/**
 * The patch engine, compiled from the same Rust code the contract runs. It
 * tells in advance the exact bytes an emergency will install.
 */

/** @typedef {import("./cliquet.js").Door} Door */
/** @typedef {import("./cliquet.js").Rule} Rule */

/** Keep in step with `error` in `crates/patch-web/src/lib.rs`. */
const REFUSALS = [
  "MalformedCode",
  "BadDoorCount",
  "DuplicateDoor",
  "UnknownFunction",
  "UnsupportedSignature",
  "NoSuchArgument",
  "BadCap",
  "TooManyGuards",
  "NoStorage",
];

const MAX_DOORS = 8;
const MAX_NAME = 32;
const MAX_CODE = 128 * 1024;
/** Caps are below this. Keep in step with `CAP_LIMIT` in `crates/patch/src/lib.rs`. */
const CAP_LIMIT = 1n << 55n;
const DOORS_AT = 24;
const DOOR_SIZE = 8 + MAX_NAME;
const CODE_AT = DOORS_AT + MAX_DOORS * DOOR_SIZE;

export class CannotPatch extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(reason);
    this.name = "CannotPatch";
  }
}

export class Engine {
  /** @param {BufferSource} wasm `artifacts/patch_engine.wasm` */
  static async load(wasm) {
    const { instance } = await WebAssembly.instantiate(wasm);
    return new Engine(instance);
  }

  /** @param {WebAssembly.Instance} instance */
  constructor(instance) {
    this.wasm = /** @type {any} */ (instance.exports);
  }

  /**
   * @param {Uint8Array} code @param {Door[]} doors @param {Rule} rule
   * @param {number} number of the guard, as the fleet will count it
   * @returns {Uint8Array}
   */
  patch(code, doors, rule, number) {
    if (code.length > MAX_CODE) throw new CannotPatch("MalformedCode");
    if (doors.length > MAX_DOORS) throw new CannotPatch("BadDoorCount");
    const total = rule.tag === "Cap" ? rule.values[0] : 0n;
    // Checked here too, because it would not fit in the request.
    if (total < 0n || total >= CAP_LIMIT) throw new CannotPatch("BadCap");
    const memory = this.wasm.memory.buffer;
    const request = new DataView(memory, this.wasm.request());
    const bytes = new Uint8Array(memory, this.wasm.request());
    request.setUint32(0, code.length, true);
    request.setUint32(4, doors.length, true);
    request.setUint32(8, rule.tag === "Cap" ? 1 : 0, true);
    request.setUint32(12, number, true);
    request.setBigInt64(16, total, true);
    doors.forEach((door, i) => {
      const name = new TextEncoder().encode(door.function);
      if (name.length > MAX_NAME) throw new CannotPatch("UnknownFunction");
      const at = DOORS_AT + i * DOOR_SIZE;
      request.setUint32(at, name.length, true);
      request.setUint32(at + 4, door.amount_arg, true);
      bytes.set(name, at + 8);
    });
    bytes.set(code, CODE_AT);
    const size = this.wasm.run();
    if (size < 0) throw new CannotPatch(REFUSALS[-size - 1]);
    return new Uint8Array(memory, this.wasm.output(), size).slice();
  }
}
