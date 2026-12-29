// @ts-check
/**
 * The patch engine, compiled from the same Rust code the contract runs. It
 * tells in advance the exact bytes an emergency will install.
 */

/** @typedef {import("./cliquet.js").Door} Door */
/** @typedef {import("./rules.js").Rule} Rule */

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
  "BadPeriod",
  "NoClock",
  "NoComparison",
  "NoLists",
  "UnknownField",
];

const MAX_DOORS = 8;
const MAX_NAME = 32;
const MAX_CODE = 128 * 1024;
/** Caps are below this. Keep in step with `CAP_LIMIT` in `crates/patch/src/lib.rs`. */
const CAP_LIMIT = 1n << 55n;
const FIELD_AT = 28;
const NAME_SIZE = 4 + MAX_NAME;
const DOORS_AT = FIELD_AT + NAME_SIZE;
const DOOR_SIZE = 4 + NAME_SIZE;
const CODE_AT = DOORS_AT + MAX_DOORS * DOOR_SIZE;

/**
 * What the engine needs to know of a rule, besides the counter.
 * @param {Rule} rule @returns {{ kind: number, total?: bigint, number?: number, field?: string }}
 */
function plain(rule) {
  switch (rule.tag) {
    case "Close":
      return { kind: 0 };
    case "Cap":
      return { kind: 1, total: rule.values[0] };
    case "CapPer": {
      const [total, period] = rule.values;
      return { kind: period.tag === "Seconds" ? 2 : 3, total, number: period.values[0] };
    }
    case "Distinct":
      return { kind: 4, number: rule.values[0] };
    case "Without":
      return { kind: 5, field: rule.values[0], number: rule.values[1] };
  }
}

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
    const { kind, total = 0n, number: ruled = 0, field = "" } = plain(rule);
    // Checked here too, because it would not fit in the request.
    if (total < 0n || total >= CAP_LIMIT) throw new CannotPatch("BadCap");
    const memory = this.wasm.memory.buffer;
    const request = new DataView(memory, this.wasm.request());
    const bytes = new Uint8Array(memory, this.wasm.request());
    const write = (
      /** @type {number} */ at,
      /** @type {string} */ text,
      /** @type {string} */ no,
    ) => {
      const name = new TextEncoder().encode(text);
      if (name.length > MAX_NAME) throw new CannotPatch(no);
      request.setUint32(at, name.length, true);
      bytes.set(name, at + 4);
    };
    request.setUint32(0, code.length, true);
    request.setUint32(4, doors.length, true);
    request.setUint32(8, kind, true);
    request.setUint32(12, number, true);
    request.setBigInt64(16, total, true);
    request.setUint32(24, ruled, true);
    write(FIELD_AT, field, "UnknownField");
    doors.forEach((door, i) => {
      const at = DOORS_AT + i * DOOR_SIZE;
      request.setUint32(at, door.arg, true);
      write(at + 4, door.function, "UnknownFunction");
    });
    bytes.set(code, CODE_AT);
    const size = this.wasm.run();
    if (size < 0) throw new CannotPatch(REFUSALS[-size - 1]);
    return new Uint8Array(memory, this.wasm.output(), size).slice();
  }
}
