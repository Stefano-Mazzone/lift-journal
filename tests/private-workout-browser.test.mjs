import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openVault } from "../stage6b-vault-core.mjs";
import { fictionalHistory } from "../private-workout.mjs";

const require = createRequire(import.meta.url);
const origin = "http://127.0.0.1:8008";
const url = origin + "/private-workout-preview.html";
const owner = "fictional-owner";
const phrase = "fictional preview passphrase";
const sdk = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm";
const allowed = new Set(["private-workout-preview.html", "private-workout-ui.mjs", "private-workout.mjs",
  "encrypted-editor-storage.mjs", "encrypted-editor.mjs", "stage6b-vault-core.mjs", "auth-config.js"]);
const mock = `
export function createClient() {
  let id = "fictional-owner", callback;
  window.testAuth = {
    calls: 0, reject: false, hang: false, weak: false,
    change(next) { id = next; callback(next ? "SIGNED_IN" : "SIGNED_OUT", next ? { user: { id } } : null); }
  };
  return { auth: {
    async getUser() {
      window.testAuth.calls++;
      if (window.testAuth.hang) await new Promise(() => {});
      if (window.testAuth.weak) return { error: { name: "AuthRetryableFetchError", status: 503 } };
      return window.testAuth.reject ? { error: new Error("Session revoked") } :
        { data: { user: id ? { id } : null } };
    },
    onAuthStateChange(next) { callback = next; }
  } };
}
`;
async function browserContext(t) {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.LJ_CHROMIUM_BIN });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true });
  const unexpected = [], errors = [];
  await context.route("**/*", async route => {
    const target = new URL(route.request().url());
    const name = target.pathname.slice(1);
    if (target.href === sdk) {
      await route.fulfill({ contentType: "text/javascript",
        headers: { "access-control-allow-origin": origin }, body: mock });
    } else if (target.origin === origin && allowed.has(name)) {
      await route.fulfill({ contentType: name.endsWith(".html") ? "text/html" : "text/javascript",
        body: await readFile(new URL("../" + name, import.meta.url), "utf8") });
    } else {
      unexpected.push(target.href);
      await route.abort();
    }
  });
  async function page() {
    const tab = await context.newPage();
    tab.setDefaultTimeout(6000);
    tab.on("pageerror", error => errors.push(error.message));
    await tab.goto(url);
    return tab;
  }
  return { context, page, unexpected, errors };
}

const onlyBrowser = { skip: process.env.LJ_BROWSER_TESTS !== "1" && "set LJ_BROWSER_TESTS=1", timeout: 90_000 };
test("private browser preview integrates History, favorites, offline saves, lock and recovery", onlyBrowser, async t => {
  const { context, page, unexpected, errors } = await browserContext(t);
  const a = await page(), b = await page();
  const original = { "lift-journal-v1": "fictional original",
    "lift-journal-private-v1:fictional-owner": "fictional backup" };
  await a.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, original);
  const status = (tab, text) => tab.getByRole("status").filter({ hasText: text }).waitFor();
  const access = async (tab, action, expected, value = phrase) => {
    await tab.fill("#phrase", value);
    await tab.click(`#access button[value="${action}"]`);
    await status(tab, expected);
  };
  const openWorkout = tab => tab.getByRole("button", { name: "Fictional workout 300", exact: true }).click();
  const weight = tab => tab.locator("[name=weight]").first();
  await access(a, "create", "Fictional history created");
  await access(b, "open", "Cannot unlock", "wrong fictional passphrase");
  await Promise.all([access(a, "open", "Unlocked revision 1"), access(b, "open", "Unlocked revision 1")]);
  assert.equal(await a.locator("#history-list li").count(), 25);
  await a.click("#later");
  assert.match(await a.textContent("#history-count"), /26–50 of 300/);
  await a.fill("#filter", "workout 300");
  assert.equal(await a.locator("#history-list li").count(), 1);
  await a.click("#show-favorites");
  assert.deepEqual(await a.locator("#favorite-list li").allTextContents(), fictionalHistory().favoriteMovements);
  await a.click("#show-history");
  await Promise.all([openWorkout(a), openWorkout(b)]);
  const calls = await a.evaluate(() => window.testAuth.calls);
  assert.match(await a.textContent("#session-time"), /Session time remaining (120|119):/);
  await context.setOffline(true);
  await status(a, "Offline. This unlocked workspace");
  await weight(a).fill("25");
  await a.locator("[name=reps]").first().fill("10");
  await a.locator("[name=done]").first().uncheck();
  await status(a, "Saved encrypted revision 2 offline");
  assert.equal(await a.evaluate(() => window.testAuth.calls), calls);
  await weight(a).fill("99");
  assert.equal(await a.textContent("#edit-status"), "Unsaved changes");
  // Headless CDP suspension does not consistently deliver the DOM freeze event.
  await a.evaluate(() => document.dispatchEvent(new Event("freeze")));
  await status(a, "Unconfirmed edits may be missing");
  const lifecycle = await context.newCDPSession(a);
  await lifecycle.send("Page.setWebLifecycleState", { state: "frozen" });
  await lifecycle.send("Page.setWebLifecycleState", { state: "active" });
  assert.equal(await a.locator("#history-list li, #favorite-list li, #exercises input").count(), 0);
  await access(a, "resume", "Cannot unlock", "wrong fictional passphrase");
  await access(a, "resume", "Resumed revision 2");
  assert.equal(await weight(a).inputValue(), "25");
  assert.equal(await a.evaluate(() => window.testAuth.calls), calls);
  assert.equal(await a.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await a.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await status(a, "Enter the workspace passphrase to resume");
  await access(a, "resume", "Resumed revision 2");
  await weight(b).fill("50");
  await b.click("#save");
  await status(b, "Another tab saved a newer revision");
  await a.click("#lock");
  assert.equal(await a.locator("#history-list li").count(), 0);
  assert.equal(await a.locator("#phrase").isDisabled(), true);
  // Routes supply the page under network emulation, so pin its startup
  // connectivity flag for the cold-reload check as well.
  await a.addInitScript(() => {
    if (location.search === "?cold-offline") Object.defineProperty(navigator, "onLine", { value: false });
  });
  await a.evaluate(() => history.replaceState(null, "", "?cold-offline"));
  await a.reload();
  await status(a, "Create or unlock a fictional workspace");
  assert.equal(await a.locator("#phrase").isDisabled(), true);
  assert.equal(await a.locator("#workspace").isHidden(), true);
  assert.equal(await a.evaluate(() => window.testAuth.calls), 0);
  await context.setOffline(false);
  await status(b, "Account reverified");
  await a.goto(url);
  await access(a, "open", "Unlocked revision 2");
  await openWorkout(a);
  assert.equal(await weight(a).inputValue(), "25");
  await a.evaluate(() => {
    window.actualPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => { throw new DOMException("Injected storage full", "QuotaExceededError"); };
  });
  await weight(a).fill("35");
  await a.click("#save");
  await status(a, "Injected storage full");
  await a.evaluate(() => { IDBObjectStore.prototype.put = window.actualPut; });
  await a.fill("#backup-phrase", phrase);
  const [download] = await Promise.all([a.waitForEvent("download"), a.click("#export")]);
  const backup = await readFile(await download.path(), "utf8");
  const expected = fictionalHistory();
  Object.assign(expected.sessions["workout-0"].exercises[0].sets[0], { weight: "25", reps: "10", done: false });
  assert.deepEqual(await openVault({ userId: owner, passphrase: phrase, encryptedRecord: backup }), expected);
  await context.setOffline(true);
  await a.evaluate(() => { window.testAuth.reject = true; });
  await context.setOffline(false);
  await status(a, "Account verification failed");
  assert.equal(await a.locator("#workspace").isHidden(), true);
  await a.evaluate(() => { window.testAuth.reject = false; });
  await access(a, "open", "Unlocked revision 2");
  await openWorkout(a);
  await weight(a).fill("26");
  await a.evaluate(() => { window.testAuth.weak = true; });
  await a.locator("[name=done]").first().check();
  await status(a, "Save failed: Network verification unavailable");
  assert.equal(await weight(a).inputValue(), "26");
  assert.equal(await a.locator("#save").isDisabled(), true);
  await context.setOffline(true);
  assert.equal(await a.locator("#save").isDisabled(), true);
  await a.evaluate(() => { window.testAuth.hang = true; });
  await context.setOffline(false);
  await a.getByRole("status").filter({ hasText: "Account verification timed out" }).waitFor({ timeout: 15_000 });
  assert.equal(await a.locator("#save").isDisabled(), true);
  await a.evaluate(() => { window.testAuth.hang = window.testAuth.weak = false; });
  await a.click("#retry-verification");
  await status(a, "Account reverified");
  await a.click("#save");
  await status(a, "Saved encrypted revision 3");
  await b.evaluate(() => window.testAuth.change("fictional-admin"));
  await status(b, "Account changed");
  await access(b, "open", "Create a fictional workspace for this account first");
  await b.evaluate(() => window.testAuth.change("fictional-owner"));
  await access(b, "previous", "Unlocked revision 2 (read-only)");
  await openWorkout(b);
  assert.equal(await weight(b).inputValue(), "25");
  assert.equal(await b.locator("#save").isDisabled(), true);
  assert.deepEqual(await b.evaluate(() => Object.fromEntries(Object.entries(localStorage))), original);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});

test("Chromium benchmarks fictional histories and checks expiry without persisting a lease", onlyBrowser, async t => {
  const { context, page } = await browserContext(t);
  const tab = await page();
  const cdp = await context.newCDPSession(tab);
  for (const [count, throttle] of [[300, 1], [3000, 1], [3000, 4]]) {
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
    const metrics = await tab.evaluate(async ({ count, throttle, phrase }) => {
      const { createPrivateWorkout, openPrivateWorkout, fictionalHistory, historyIndex } = await import("/private-workout.mjs");
      const { privateWorkoutStorage } = await import("/encrypted-editor-storage.mjs");
      const { sealVault, openVault } = await import("/stage6b-vault-core.mjs");
      const data = fictionalHistory(count);
      const owner = "benchmark-" + count + "-" + throttle;
      const store = privateWorkoutStorage();
      const signal = new AbortController().signal;
      const args = { store, passphrase: phrase, signal, reverify: async () => owner, count };
      const result = {
        count, throttle, bytes: new TextEncoder().encode(JSON.stringify(data)).length
      };
      const measure = async (name, operation) => {
        const start = performance.now();
        const value = await operation();
        result[name] = Math.round((performance.now() - start) * 10) / 10;
        return value;
      };
      const envelope = { unit: data.unit, sessions: {}, editor: { format: "isolated-editor-v1", revision: 1, data } };
      const old = await sealVault({ userId: owner, passphrase: phrase, data: envelope });
      await measure("priorCryptoSaveMs", async () => {
        await openVault({ userId: owner, passphrase: phrase, encryptedRecord: old });
        await sealVault({ userId: owner, passphrase: phrase, data: envelope });
      });
      await measure("createMs", () => createPrivateWorkout(args));
      const stored = await measure("idbReadMs", () => store.read(owner, signal));
      result.ciphertextBytes = stored.current.ciphertext.byteLength;
      let now = 0;
      const opened = await measure("unlockMs", () => openPrivateWorkout({
        ...args, now: () => now, monotonic: () => now, windowMs: 10
      }));
      const history = await measure("historyMs", () => historyIndex(opened.data));
      if (history.length !== count) throw Error("History length mismatch.");
      const competing = await openPrivateWorkout(args);
      const saveArgs = { id: "workout-0", offline: true, signal,
        exercises: data.sessions["workout-0"].exercises.map(exercise => structuredClone(exercise.sets)) };
      saveArgs.exercises[0][0].done = false;
      const saves = await measure("concurrentSavesMs", () =>
        Promise.allSettled([opened.save(saveArgs), competing.save(saveArgs)]));
      if (saves.filter(save => save.status === "fulfilled").length !== 1) throw Error("CAS did not isolate saves.");
      const fresh = await openPrivateWorkout(args);
      saveArgs.exercises[0][0].done = true;
      await measure("singleSaveMs", () => fresh.save(saveArgs));
      const repeated = [];
      for (let set = 0; set < 5; set++) {
        saveArgs.exercises[0][0].done = !saveArgs.exercises[0][0].done;
        const start = performance.now();
        await fresh.save(saveArgs);
        repeated.push(performance.now() - start);
      }
      repeated.sort((a, b) => a - b);
      result.repeatedMedianMs = Math.round(repeated[2]);
      result.repeatedMaxMs = Math.round(repeated[4]);
      now = 10;
      try { await opened.save(saveArgs); }
      catch (error) {
        if (!/expired/.test(error.message)) throw error;
        return result;
      }
      throw Error("Expired lease allowed an offline write.");
    }, { count, throttle, phrase });
    t.diagnostic(JSON.stringify(metrics));
  }
});

test("completion checkpoints drain on freeze and reconcile an unacknowledged commit", onlyBrowser, async t => {
  const { context, page, errors } = await browserContext(t);
  const tab = await page();
  const status = text => tab.getByRole("status").filter({ hasText: text }).waitFor();
  const access = async (action, expected) => {
    await tab.fill("#phrase", phrase);
    await tab.click(`#access button[value="${action}"]`);
    await status(expected);
  };
  const openWorkout = () => tab.getByRole("button", { name: "Fictional workout 300", exact: true }).click();
  const done = tab.locator("[name=done]");
  await access("create", "Fictional history created");
  await access("open", "Unlocked revision 1");
  await openWorkout();
  await context.setOffline(true);
  await status("Offline. This unlocked workspace");
  await tab.locator("[name=weight]").first().fill("42.5");
  await tab.locator("[name=reps]").first().fill("7");
  await tab.evaluate(() => {
    window.putStatus = [];
    const put = IDBObjectStore.prototype.put;
    window.originalCheckpointPut = put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      request.addEventListener("success", () => {
        window.putStatus.push(document.getElementById("status").textContent);
      });
      return request;
    };
    for (const box of [...document.querySelectorAll("[name=done]")].slice(0, 3)) box.click();
    document.dispatchEvent(new Event("freeze"));
  });
  const lifecycle = await context.newCDPSession(tab);
  await lifecycle.send("Page.setWebLifecycleState", { state: "frozen" });
  await lifecycle.send("Page.setWebLifecycleState", { state: "active" });
  await status("Paused. Saved encrypted revision 3");
  assert.deepEqual(await tab.evaluate(() => window.putStatus), [
    "Paused. Checking the submitted encrypted save.", "Paused. Checking the submitted encrypted save."
  ]);
  assert.equal(await tab.locator("#exercises input").count(), 0);
  await access("resume", "Resumed revision 3");
  for (let i = 0; i < 3; i++) assert.equal(await done.nth(i).isChecked(), false);
  assert.equal(await tab.locator("[name=weight]").first().inputValue(), "42.5");
  assert.equal(await tab.locator("[name=reps]").first().inputValue(), "7");

  await tab.evaluate(() => {
    IDBObjectStore.prototype.put = function (...args) {
      const request = window.originalCheckpointPut.apply(this, args);
      request.addEventListener("success", () => this.transaction.abort());
      return request;
    };
  });
  await done.nth(0).check();
  await status("Save failed");
  assert.equal(await done.nth(0).isChecked(), true);
  await tab.evaluate(() => {
    IDBObjectStore.prototype.put = function (...args) {
      // Deliver teardown before the app's completion callback can acknowledge
      // the already committed transaction.
      this.transaction.addEventListener("complete", () => window.dispatchEvent(new Event("pagehide")), { capture: true });
      return window.originalCheckpointPut.apply(this, args);
    };
  });
  await tab.click("#save");
  await status("Private workspace locked on navigation");
  await tab.evaluate(() => { IDBObjectStore.prototype.put = window.originalCheckpointPut; });
  await context.setOffline(false);
  await access("open", "Unlocked revision 4");
  await openWorkout();
  assert.equal(await done.nth(0).isChecked(), true);
  assert.equal(await done.nth(1).isChecked(), false);
  await done.nth(1).check();
  await status("Saved encrypted revision 5");
  assert.deepEqual(errors, []);
});
