// A judge's whole visit, in real browsers. It runs on the practice network;
// NETWORK=testnet plays it on the public one, both visits at the same time.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { chromium, webkit } from "playwright";
import { demoServer, listen } from "../../server/index.js";

const NETWORK = process.env.NETWORK ?? "practice";
const timeout = NETWORK === "practice" ? 40_000 : 120_000;

/** Every button of the visit, and the refusal it must end with, if any. */
const VISIT = [
  ["Open my bank"],
  ["Borrow 800 XLM from vault 1"],
  ["Wake the guardian"],
  ["Turn the crank"],
  ["Be the thief again"],
  ["Borrow 300 XLM from vault 2"],
  ["Borrow 300 more", "CapReached"],
  ["Send 300 XLM to a friend instead", "CapReached"],
  ["As a customer, withdraw 2,500 XLM"],
  ["Now, steal the guardian’s key"],
  ["Close withdrawals", "ProtectedFunction"],
  ["Slip in code of my own", "WrongCode"],
  ["Put the old code back", "WrongCode"],
  ["Take the patch off", "NotSigner"],
  ["Raise the cap to 9,000 XLM", "CapReached"],
  ["Check what changed"],
  ["Compare the bytes"],
  ["Wake the signers"],
  ["Signer 1: propose the repaired code"],
  ["Signer 1: install it alone", "NotEnoughApprovals"],
  ["Signer 2: approve"],
  ["Install it right now", "TooEarly"],
  ["Install the repaired code"],
  ["Send the thief one more time", "DepositBacksDebt"],
  ["Close the case"],
];

let server;
let address;
before(async () => {
  server = demoServer();
  address = await listen(server, 0);
});
after(() => server.close());

/** Opens the page, and notes what goes wrong or leaves this computer. */
async function open(browser, options) {
  const page = await browser.newPage({ reducedMotion: "reduce", ...options });
  page.setDefaultTimeout(timeout);
  const troubles = [];
  const outside = [];
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && troubles.push(m.text()));
  page.on("pageerror", (e) => troubles.push(e.message));
  page.on("request", (r) => {
    if (!/^(blob|data):/.test(r.url()) && !r.url().startsWith(address)) outside.push(r.url());
  });
  await page.goto(`${address}/?network=${NETWORK}`);
  return { page, troubles, outside };
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

const BROWSERS = [
  ["Chromium, on a computer", chromium, { viewport: { width: 1440, height: 900 } }],
  ["WebKit, on a phone", webkit, { viewport: { width: 390, height: 844 }, hasTouch: true }],
];

describe("the visit", { concurrency: true }, () => {
  for (const [name, type, options] of BROWSERS) {
    const skip = !existsSync(type.executablePath()) && "run `npx playwright install` first";
    test(name, { skip }, async () => {
      const browser = await type.launch();
      try {
        const { page, troubles, outside } = await open(browser, options);
        for (const [label, refusal] of VISIT) {
          const button = page.getByRole("button", { name: label, exact: true });
          const move = page.locator(".now .move").filter({ has: button });
          await button.click();
          await page.waitForFunction(() => !document.querySelector("#panel.busy"));
          assert.deepEqual(
            await page.locator(".trouble").allInnerTexts(),
            [],
            `${label} ${troubles}`,
          );
          assert.equal(await overflow(page), 0, `${label}: wider than the screen`);
          if (refusal) {
            assert.match(await move.innerText(), new RegExp(refusal), label);
          }
          if (label === "Compare the bytes") {
            const sheet = await page.locator("#sheet").innerText();
            assert.match(sheet, /18 functions, identical to the byte/);
            assert.match(sheet, /4 guards added/);
          }
        }
        await page.getByText("You sent 19 transactions, and 10 of them were refused.").waitFor();
        await page.waitForFunction(() => {
          const proofs = [...document.querySelectorAll(".receipt .proof")];
          return proofs.every((proof) => /^[0-9a-f]{6}…/.test(proof.textContent ?? ""));
        });
        assert.equal(await page.locator(".receipt").count(), 19);
        assert.deepEqual(troubles, []);
        if (NETWORK === "practice") assert.deepEqual(outside, [], "practice needs no internet");
      } finally {
        await browser.close();
      }
    });
  }
});

describe("when the test network is down", () => {
  const skip = !existsSync(chromium.executablePath()) && "run `npx playwright install` first";
  test("the page offers the practice network", { skip }, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.route(/stellar\.org/, (route) => route.abort());
      await page.goto(address);
      await page.getByRole("button", { name: "Open my bank" }).click();
      await page.getByRole("button", { name: "play there instead" }).click();
      await page.getByRole("button", { name: "Open my bank" }).click();
      await page.getByRole("button", { name: "Borrow 800 XLM from vault 1" }).waitFor();
    } finally {
      await browser.close();
    }
  });
});
