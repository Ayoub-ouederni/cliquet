// The page's own reading of a patch, against the engine's.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { LENDING_DOORS } from "../../client/bank.js";
import { cap, CLOSE } from "../../client/cliquet.js";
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

test("changing any bit of a guard is noticed, or shows in its cap", () => {
  const door = LENDING_DOORS[0];
  // Line 32 is the cap, which a guardian is free to choose.
  for (const rule of [cap(500n), cap((1n << 55n) - 1n), CLOSE]) {
    const patched = engine.patch(vault, [door], rule, 7);
    const guard = anatomy(patched).functions.at(-1);
    const lines = (code) => compare(vault, code).added[0].listing.map((line) => line.code);
    const honest = lines(patched);
    for (let bit = guard.start * 8; bit < guard.end * 8; bit++) {
      const altered = patched.slice();
      altered[bit >> 3] ^= 1 << (bit & 7);
      let surprises;
      try {
        surprises = compare(vault, altered).surprises;
      } catch {
        continue; // not even a module
      }
      if (surprises.length > 0) continue;
      const changed = lines(altered).flatMap((line, i) => (line === honest[i] ? [] : [i]));
      assert.equal(String(changed), "32", `bit ${bit - guard.start * 8}`);
    }
  }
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
  const folder = new URL("../real/", import.meta.url);
  const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".wasm")) : [];
  if (files.length === 0) return t.skip("run `npm run fetch-real` first");
  let patches = 0;
  for (const file of files) {
    const code = new Uint8Array(readFileSync(new URL(file, folder)));
    for (const name of anatomy(code).exports.keys()) {
      for (const rule of [CLOSE, cap(1n)]) {
        let patched;
        try {
          patched = engine.patch(code, [{ function: name, amount_arg: 0 }], rule, 0);
        } catch (e) {
          if (e instanceof CannotPatch) continue;
          throw e;
        }
        assert.deepEqual(compare(code, patched).surprises, [], `${file} ${name}`);
        patches += 1;
      }
    }
  }
  t.diagnostic(`${patches} patches checked on ${files.length} contracts`);
});
