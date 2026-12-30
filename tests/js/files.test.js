// The compiled files in the repository: contracts match their checksums, and the
// page is the one its sources give. CI compiles the contracts again.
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

test("the README links to what is deployed, and to the evidence", async () => {
  const [readme, testnet, evidence] = await Promise.all(
    ["README.md", "deployments/testnet.json", "deployments/evidence.json"].map((file) =>
      readFile(file, "utf8"),
    ),
  );
  const { cliquet, playground } = JSON.parse(testnet);
  const contracts = [...readme.matchAll(/\/contract\/(C[A-Z2-7]{55})/g)].map(([, id]) => id);
  assert.deepEqual(contracts, [cliquet.contract, playground.contract]);
  const table = [...readme.matchAll(/^\|.*\[`?(\w+)`?\]\(.*\/tx\/([0-9a-f]{64})/gm)];
  assert.equal(table.length, 14);
  const { stories } = JSON.parse(evidence);
  const steps = stories.flatMap((story) => story.steps);
  const sent = steps.filter((step) => step.tx).length;
  assert.match(readme, new RegExp(`All ${sent} transactions, in eight stories`));
  assert.equal(stories.length, 8);
  for (const [line, result, tx] of table) {
    const step = steps.find((step) => step.tx === tx);
    assert.equal(step?.result.replace("ok", "accepted"), result, line);
  }
});

test("the August 2026 file has the 36 thefts we talk about", async () => {
  const { thefts } = JSON.parse(await readFile("deployments/august-2026.json", "utf8"));
  assert.equal(thefts.length, 36);
  assert.equal(new Set(thefts.map(({ tx }) => tx)).size, 36);
  assert.equal(Math.round(thefts.reduce((sum, { usdc }) => sum + usdc, 0)), 717_519);
  assert.equal(Math.round(thefts.at(-1).seconds / 60), 53);
});
