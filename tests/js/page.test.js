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
  ["What about a faster thief?"],
  ["Open it, and allow 600 XLM an hour"],
  ["At 3 a.m., take all 2,500 XLM in one transaction", "CapReached"],
  ["Settle for 400 XLM"],
  ["As a customer, borrow 100 XLM from vault 3"],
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
        await page.getByText("You sent 24 transactions, and 11 of them were refused.").waitFor();
        await page.waitForFunction(() => {
          const proofs = [...document.querySelectorAll(".receipt .proof")];
          return proofs.every((proof) => /^[0-9a-f]{6}…/.test(proof.textContent ?? ""));
        });
        assert.equal(await page.locator(".receipt").count(), 24);
        assert.deepEqual(troubles, []);
        if (NETWORK === "practice") assert.deepEqual(outside, [], "practice needs no internet");
      } finally {
        await browser.close();
      }
    });
  }
});

describe("other choices than the usual ones", () => {
  const skip = !existsSync(chromium.executablePath()) && "run `npx playwright install` first";
  const only = NETWORK !== "practice" && "the visit covers the test network";
  /** Plays some buttons, and gives what the last one said. */
  const player = (page) => async (labels) => {
    let words = "";
    for (const label of labels) {
      const button = page.getByRole("button", { name: label, exact: true });
      const move = page.locator(".now .move").filter({ has: button });
      const out = (await move.count()) ? await move.locator(".out").elementHandle() : null;
      await button.click();
      await page.waitForFunction(() => !document.querySelector("#panel.busy"));
      words = (await out?.innerText()) ?? "";
    }
    return words;
  };

  test(
    "one door closed, the other forgotten, and signers in no hurry",
    { skip: skip || only },
    async () => {
      const browser = await chromium.launch();
      try {
        const { page, troubles } = await open(browser, {});
        const play = player(page);
        await play(["Open my bank", "Borrow 800 XLM from vault 1", "Wake the guardian"]);
        await page.getByRole("checkbox", { name: "borrow_to" }).uncheck();
        await page.locator("#rule").selectOption("close");
        await play(["Turn the crank", "Be the thief again"]);
        assert.match(await play(["Borrow 300 XLM from vault 2"]), /DoorClosed/);
        assert.match(await play(["Send 300 XLM to a friend instead"]), /This door let you through/);
        await play(["As a customer, withdraw 2,500 XLM"]);
        const lesson = await page.locator(".now .body").innerText();
        assert.match(lesson, /Closed means closed.* But the other door is still open/);
        assert.doesNotMatch(lesson, /cap/i);
        await play([
          "Now, steal the guardian’s key",
          "Close withdrawals",
          "Slip in code of my own",
        ]);
        await play(["Put the old code back", "Take the patch off"]);
        assert.match(await play(["Reopen, with a cap of 9,000 XLM"]), /at once: DoorClosed/);
        await play(["Check what changed", "Compare the bytes", "Wake the signers"]);
        await play(["Signer 1: propose the repaired code", "Signer 1: install it alone"]);
        await play(["Signer 2: approve"]);

        // Nobody tries before the delay is over. Then only one button is left.
        const late = page.getByRole("button", { name: "Install the repaired code" });
        await late.waitFor();
        const early = page.getByRole("button", { name: "Install it right now" });
        assert.equal(await early.getAttribute("aria-disabled"), "true");
        // A click on it that was already on its way works like the other one.
        await early.evaluate((button) => button.removeAttribute("aria-disabled"));
        assert.match(
          await play(["Install it right now"]),
          /All three vaults run the repaired code/,
        );
        assert.equal(await late.getAttribute("aria-disabled"), "true");
        assert.match(await play(["Send the thief one more time"]), /DepositBacksDebt/);
        await play(["What about a faster thief?"]);
        await page.getByRole("button", { name: "Open it, and allow 600 XLM an hour" }).waitFor();
        assert.deepEqual(troubles, []);
      } finally {
        await browser.close();
      }
    },
  );
});

describe("the August 2026 file", { concurrency: true }, () => {
  const views = [
    ...BROWSERS,
    ["WebKit, on a computer", webkit, { viewport: { width: 1280, height: 800 } }],
  ];
  for (const [name, type, options] of views) {
    const skip = !existsSync(type.executablePath()) && "run `npx playwright install` first";
    test(name, { skip }, async () => {
      const browser = await type.launch();
      try {
        const { page, troubles, outside } = await open(browser, options);
        const [taken, saved, slider] = ["#taken b", "#saved b", "#alarm"].map((s) =>
          page.locator(s),
        );
        const shows = async (a, b, clue) => {
          // A busy computer may draw a moment after the click.
          await taken
            .filter({ hasText: a })
            .waitFor({ timeout: 5_000 })
            .catch(() => {});
          assert.deepEqual([await taken.innerText(), await saved.innerText()], [a, b], clue);
          assert.equal(await overflow(page), 0, `${clue}: wider than the screen`);
        };
        await page.getByRole("button", { name: "A bot, 5 seconds later" }).click();
        await shows("46,372", "671,147", "the bot");
        await page.getByRole("button", { name: "Nobody", exact: true }).click();
        await shows("717,519", "0", "nobody");
        await slider.focus();
        await page.keyboard.press("Home");
        await shows("46,372", "671,147", "with the keyboard");
        await slider.fill("485");
        await shows("46,372", "671,147", "just before the second theft");
        await slider.fill("490");
        await shows("90,095", "627,424", "just after it");

        // The gate can be pulled too.
        const gate = page.locator("#night .curtain");
        await gate.scrollIntoViewIfNeeded();
        const [from, night] = [
          await gate.boundingBox(),
          await page.locator("#night").boundingBox(),
        ];
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(night.x + night.width - 2, from.y + from.height / 2, { steps: 4 });
        await page.mouse.up();
        await shows("717,519", "0", "with the gate");

        await page.getByRole("button", { name: "20 minutes later" }).click();
        await page.getByRole("button", { name: "Play the night" }).click();
        await page.waitForFunction(() =>
          /REFUSED/.test(document.querySelector("#night").innerHTML),
        );
        await shows("241,214", "476,305", "played");
        assert.equal(await page.locator("#visits a").count(), 36);
        assert.deepEqual(troubles, []);
        assert.deepEqual(NETWORK === "practice" ? outside : [], []);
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
