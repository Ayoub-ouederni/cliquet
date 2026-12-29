// The page's own reading of a patch, against the engine's.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { LENDING_DOORS } from "../../client/bank.js";
import {
  cap,
  capPer,
  CLOSE,
  distinct,
  left,
  ledgers,
  lengthOf,
  periodFrom,
  seconds,
  without,
} from "../../client/rules.js";
import { CannotPatch } from "../../client/engine.js";
import { artifact, loadEngine } from "../../client/node.js";
import { anatomy, compare } from "../../client/wasm.js";

const engine = await loadEngine();
const vault = artifact("demo_vault");

test("a patch adds one readable guard per door and touches nothing else", () => {
  const patched = engine.patch(vault, LENDING_DOORS, cap(500n), 7);
  const { untouched, added, surprises } = compare(vault, patched);
  assert.deepEqual(surprises, []);
  assert.equal(untouched, anatomy(vault).functions.length);
  assert.deepEqual(
    added.map(({ door }) => door),
    ["borrow", "borrow_to"],
  );
  const notes = added[0].listing.map(({ note }) => note).filter(Boolean);
  assert.deepEqual(notes, [
    "error 9002, UnreadableAmount",
    "the counter _clq00007",
    "storage has?",
    "the counter _clq00007",
    "storage get",
    "error 9003, CapReached",
    "the counter _clq00007",
    "storage put",
    "the original borrow",
  ]);
});

test("a closed door is a single constant", () => {
  const [{ listing }] = compare(vault, engine.patch(vault, LENDING_DOORS, CLOSE, 0)).added;
  assert.deepEqual(listing, [
    { depth: 0, code: `i64.const ${(9001n << 32n) | 3n}`, note: "error 9001, DoorClosed" },
  ]);
});

test("patches on top of patches are followed down to the original", () => {
  const capped = engine.patch(vault, LENDING_DOORS, cap(500n), 0);
  const twice = compare(vault, engine.patch(capped, LENDING_DOORS, cap(9_000n), 1));
  assert.deepEqual(twice.surprises, []);
  assert.deepEqual(
    twice.added.map(({ door }) => door),
    ["borrow", "borrow_to", "borrow", "borrow_to"],
  );
  assert.equal(twice.added[2].listing.at(-1)?.note, "the guard before this one");
  // Closing a door leaves its old guard behind, out of use.
  const closed = compare(vault, engine.patch(capped, LENDING_DOORS, CLOSE, 1));
  assert.deepEqual(closed.surprises, []);
  assert.equal(closed.added.length, 4);
});

/** The contracts written by others, when they have been downloaded. */
const folder = new URL("../real/", import.meta.url);
const real = (existsSync(folder) ? readdirSync(folder) : [])
  .filter((file) => file.endsWith(".wasm"))
  .map((file) => [file.replace(".wasm", ""), new Uint8Array(readFileSync(new URL(file, folder)))]);
const codeOf = new Map([["the vault", vault], ...real]);

/** One guard of each kind, on a contract that allows it. */
const EVERY_RULE = [
  ["the vault", "borrow", 1, cap(500n)],
  ["the vault", "borrow", 1, cap((1n << 55n) - 1n)],
  ["the vault", "borrow", 1, CLOSE],
  ["the vault", "borrow", 1, capPer(500n, seconds(3_600))],
  ["comet", "swap_exact_amount_in", 1, capPer((1n << 55n) - 1n, ledgers(17_280))],
  ["comet", "swap_exact_amount_in", 0, distinct(2)],
  ["blend_pool", "submit", 3, without("request_type", 4)],
];
for (const [name, door, arg, rule] of EVERY_RULE) {
  const words = JSON.stringify(rule, (_, value) =>
    typeof value === "bigint" ? String(value) : value,
  );
  test(`any bit changed in a guard is noticed, or shows: ${words}`, (t) => {
    const code = codeOf.get(name);
    if (!code) return t.skip("run `npm run fetch-real` first");
    const patched = engine.patch(code, [{ function: door, arg }], rule, 7);
    const honest = compare(code, patched);
    assert.deepEqual(honest.surprises, []);
    assert.deepEqual([honest.added[0].rule, honest.added[0].arg], [rule, rule === CLOSE ? 0 : arg]);

    const guard = anatomy(patched).functions.at(-1);
    let shown = 0;
    for (let bit = guard.start * 8; bit < guard.end * 8; bit++) {
      const altered = patched.slice();
      altered[bit >> 3] ^= 1 << (bit & 7);
      let seen;
      try {
        seen = compare(code, altered);
      } catch {
        continue; // not even a module
      }
      if (seen.surprises.length > 0) continue;
      // What is left is another honest guard, and it is shown for what it is.
      const [{ rule: other, arg: looksAt, listing }] = seen.added;
      const doors = [{ function: door, arg: looksAt }];
      const [expected] = compare(code, engine.patch(code, doors, other, 7)).added;
      assert.deepEqual(listing, expected.listing, `bit ${bit - guard.start * 8}`);
      assert.notDeepEqual([other, looksAt], [rule, arg], `bit ${bit - guard.start * 8}`);
      shown += 1;
    }
    t.diagnostic(`${(guard.end - guard.start) * 8} bits, ${shown} make another honest guard`);
  });
}

test("what a cap still lets through, as time goes by", () => {
  const now = { Seconds: 1_000, Ledgers: 50 };
  assert.equal(left(cap(500n), undefined, now), 500n);
  assert.equal(left(cap(500n), { used: 120n, since: 0 }, now), 380n);
  const perHour = capPer(500n, seconds(3_600));
  assert.equal(left(perHour, { used: 500n, since: 1_000 }, now), 0n);
  assert.equal(left(perHour, { used: 500n, since: 1_000 }, { ...now, Seconds: 2_800 }), 250n);
  assert.equal(left(perHour, { used: 500n, since: 1_000 }, { ...now, Seconds: 9_000 }), 500n);
  assert.equal(left(capPer(500n, ledgers(100)), { used: 500n, since: 0 }, now), 250n);
});

test("periods are read and said", () => {
  const said = ["1d", "12h", "90m", "45s", "17280l"].map((text) => lengthOf(periodFrom(text)));
  assert.deepEqual(said, ["day", "12 hours", "90 minutes", "45 seconds", "17,280 ledgers"]);
  assert.throws(() => periodFrom("1w"), /not a period/);
});

test("a guard that swaps two arguments is noticed", () => {
  const patched = engine.patch(vault, [LENDING_DOORS[0]], cap(500n), 0);
  const end = anatomy(patched).functions.at(-1).end;
  assert.deepEqual([...patched.subarray(end - 7, end - 3)], [0x20, 0, 0x20, 1]);
  patched.set([0x20, 1, 0x20, 0], end - 7);
  assert.deepEqual(compare(vault, patched).surprises, [
    "An added function does what no guard does.",
  ]);
});

test("changing any single byte of the original is noticed", () => {
  const patched = engine.patch(vault, LENDING_DOORS, CLOSE, 0);
  const { functions } = anatomy(patched);
  const middle = functions[Math.floor(functions.length / 2)];
  for (let at = middle.start + 3; at < middle.end; at++) {
    const altered = patched.slice();
    altered[at] ^= 1;
    assert.deepEqual(compare(vault, altered).surprises, ["An existing function changed."]);
  }
});

test("another program is not mistaken for a patch", () => {
  assert.notDeepEqual(compare(vault, artifact("demo_vault_fixed")).surprises, []);
});

test("contracts written by others, when they have been downloaded", (t) => {
  if (real.length === 0) return t.skip("run `npm run fetch-real` first");
  const rules = [
    CLOSE,
    cap(1n),
    capPer(1n, seconds(86_400)),
    capPer(1n, ledgers(17_280)),
    distinct(1),
    without("request_type", 4),
  ];
  let patches = 0;
  for (const [name, code] of real) {
    for (const door of anatomy(code).exports.keys()) {
      for (const rule of rules) {
        let patched;
        try {
          patched = engine.patch(code, [{ function: door, arg: 0 }], rule, 0);
        } catch (e) {
          if (e instanceof CannotPatch) continue;
          throw e;
        }
        const { surprises, added } = compare(code, patched);
        assert.deepEqual(surprises, [], `${name} ${door}`);
        assert.deepEqual(added[0].rule, rule, `${name} ${door}`);
        patches += 1;
      }
    }
  }
  t.diagnostic(`${patches} patches checked on ${real.length} contracts`);
});
