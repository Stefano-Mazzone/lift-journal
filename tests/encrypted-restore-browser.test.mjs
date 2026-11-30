import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sealVault } from "../stage6b-vault-core.mjs";

const require = createRequire(import.meta.url);
const origin = "http://127.0.0.1:8006";
const sdk = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm";
const owner = "fictional-owner";
const passphrase = "fictional browser recovery phrase";
const paths = new Set([
  "/encrypted-restore-test.html", "/encrypted-restore-ui.mjs", "/encrypted-restore.mjs",
  "/encrypted-restore-storage.mjs", "/auth-config.js", "/stage6b-vault-core.mjs",
  "/stage6c3a-readonly-model.mjs"
]);

test("Chromium restores both encrypted formats and reopens after reload with controlled auth", {
  skip: process.env.LJ_BROWSER_TESTS !== "1" && "set LJ_BROWSER_TESTS=1 to run Chromium",
  timeout: 45_000
}, async t => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.LJ_CHROMIUM_BIN });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const unexpected = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.href === sdk) {
      await route.fulfill({
        contentType: "text/javascript", headers: { "access-control-allow-origin": origin },
        body: `export const createClient = () => ({ auth: {
          getUser: async () => ({ data: { user: { id: window.testAccount } } }),
          onAuthStateChange() {}
        } });`
      });
    } else if (url.origin === origin && paths.has(url.pathname)) {
      await route.fulfill({
        contentType: url.pathname.endsWith(".html") ? "text/html" : "text/javascript",
        body: await readFile(new URL(".." + url.pathname, import.meta.url), "utf8")
      });
    } else {
      unexpected.push(url.href);
      await route.abort();
    }
  });
  await context.addInitScript(id => { window.testAccount = id; }, owner);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin + "/encrypted-restore-test.html");
  const data = { unit: "lb", sessions: { fictional: {
    name: "Fictional browser workout", exercises: [{ name: "Goblet Squat", sets: [{ done: true }] }]
  } } };
  const sealed = await sealVault({ userId: owner, passphrase, data });
  const v2 = JSON.stringify({
    format: "lift-journal-private-v2-test", exported: "2026-11-18T12:00:00.000Z",
    head: JSON.stringify({ version: 2, ownerId: owner, revision: 1, slot: 0 }),
    slots: [JSON.stringify({ version: 2, ownerId: owner, revision: 1, sealed }), null]
  });
  const sentinels = {
    "lift-journal-v1": JSON.stringify(data),
    ["lift-journal-private-v1:" + owner]: sealed,
    ["lift-journal-private-v1:" + owner + ":recovery-1"]: sealed,
    ["lift-journal-private-v2:" + owner + ":head"]: "fictional active head",
    ["lift-journal-private-v2:" + owner + ":slot-0"]: "fictional active slot"
  };
  await page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, sentinels);

  const selectFile = raw => page.setInputFiles("#backup", {
    name: "fictional-backup.json", mimeType: "application/json", buffer: Buffer.from(raw)
  });
  const click = async (action, phrase = passphrase) => {
    await page.fill("#phrase", phrase);
    await page.click(`button[value="${action}"]`);
  };
  const status = text => page.getByRole("status").filter({ hasText: text }).waitFor();
  for (const raw of [sealed, v2]) {
    await selectFile(raw);
    await click("validate", "incorrect fictional phrase");
    await status("Unable to unlock vault");
    assert.equal(await page.locator("#save").isDisabled(), true);
    await click("validate");
    await status("Backup verified. No copy saved yet.");
    await click("save");
    await status("Isolated copy saved.");
    const id = await page.inputValue("#copy-id");
    assert.match(id, /^[0-9a-f-]{36}$/);
    await page.reload();
    await selectFile(raw);
    await page.fill("#copy-id", id);
    await page.evaluate(() => { window.testAccount = "fictional-admin"; });
    await click("reopen");
    await status("No restored copy for this account");
    await page.evaluate(id => { window.testAccount = id; }, owner);
    await click("reopen");
    await status("Reopened and matched the original encrypted file.");
    assert.match(await page.textContent("#status"), /1 workouts/);
  }

  const transaction = await page.evaluate(async () => {
    const { encryptedRestoreDestination } = await import("/encrypted-restore-storage.mjs");
    const destination = encryptedRestoreDestination();
    await destination.add({ id: "existing", owner: "fixture", raw: "original encrypted fixture" });
    const controller = new AbortController();
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      request.addEventListener("success", () => controller.abort(), { once: true });
      return request;
    };
    let interrupted;
    try {
      await destination.add({ id: "interrupted", owner: "fixture", raw: "fixture" }, controller.signal);
    } catch (error) { interrupted = error.name; }
    finally { IDBObjectStore.prototype.add = add; }
    let duplicate;
    try {
      await destination.add({ id: "existing", owner: "fixture", raw: "different fixture" });
    } catch (error) { duplicate = error.name; }
    IDBObjectStore.prototype.add = () => { throw new DOMException("Injected quota failure", "QuotaExceededError"); };
    let quota;
    try {
      await destination.add({ id: "over-quota", owner: "fixture", raw: "fixture" });
    } catch (error) { quota = error.name; }
    finally { IDBObjectStore.prototype.add = add; }
    return { interrupted, duplicate, quota,
      absent: (await destination.read("interrupted")) === undefined,
      quotaAbsent: (await destination.read("over-quota")) === undefined,
      existing: (await destination.read("existing")).raw };
  });
  assert.deepEqual(transaction, {
    interrupted: "AbortError", duplicate: "ConstraintError", quota: "QuotaExceededError",
    absent: true, quotaAbsent: true, existing: "original encrypted fixture"
  });
  assert.deepEqual(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage))), sentinels);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});
