// The compiled files in the repository are the ones the sources give.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the artifacts match their checksums", async () => {
  const sums = (await readFile("artifacts/SHA256SUMS", "utf8")).trim().split("\n");
  const files = (await readdir("artifacts")).filter((file) => file.endsWith(".wasm"));
  assert.equal(sums.length, files.length);
  for (const line of sums) {
    const [sum, file] = line.split(/\s+/);
    const bytes = await readFile(join("artifacts", file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sum, file);
  }
});

test("web/dist is what `npm run build:web` gives", async () => {
  const fresh = await mkdtemp(join(tmpdir(), "cliquet-"));
  try {
    execFileSync(process.execPath, ["scripts/build-web.mjs", fresh]);
    const list = async (folder) =>
      (await readdir(folder, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
        .sort();
    const names = await list(fresh);
    assert.deepEqual(await list("web/dist"), names);
    for (const name of names) {
      const [a, b] = await Promise.all(["web/dist", fresh].map((dir) => readFile(join(dir, name))));
      assert.ok(a.equals(b), `${name} is out of date: npm run build:web`);
    }
  } finally {
    await rm(fresh, { recursive: true });
  }
});
