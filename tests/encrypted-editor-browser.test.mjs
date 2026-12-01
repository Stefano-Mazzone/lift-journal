import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { openVault } from "../stage6b-vault-core.mjs";
import { fictionalWorkoutData } from "../encrypted-editor.mjs";

const require = createRequire(import.meta.url);
const origin = "http://127.0.0.1:8008";
const owner = "fictional-owner";
const phrase = "fictional editor acceptance phrase";
const sdk = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm";
const sources = new Set([
  "encrypted-editor-test.html", "encrypted-editor-ui.mjs", "encrypted-editor.mjs",
  "encrypted-editor-storage.mjs", "auth-config.js", "stage6b-vault-core.mjs",
  "encrypted-restore-test.html", "encrypted-restore-ui.mjs", "encrypted-restore.mjs",
  "encrypted-restore-storage.mjs", "stage6c3a-readonly-model.mjs"
]);
const mock = `
export function createClient() {
  let account = "fictional-owner", listener, pending;
  window.testAuth = {
    change(id) {
      account = id;
      listener(id ? "SIGNED_IN" : "SIGNED_OUT", id ? { user: { id } } : null);
    },
    pause() { window.paused = new Promise(resolve => { pending = resolve; }); },
    resume() { pending(); window.paused = null; window.verificationWaiting = false; }
  };
  return { auth: {
    async getUser() {
      const id = account;
      if (window.paused) { window.verificationWaiting = true; await window.paused; }
      return { data: { user: id ? { id } : null } };
    },
    onAuthStateChange(callback) { listener = callback; }
  } };
}
`;

test("Chromium serializes encrypted saves, invalidates editing sessions, and rehearses backup recovery", {
  skip: process.env.LJ_BROWSER_TESTS !== "1" && "set LJ_BROWSER_TESTS=1 to enable Chromium",
  timeout: 60_000
}, async t => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ executablePath: process.env.LJ_CHROMIUM_BIN });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const unexpected = [], errors = [];
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    const name = url.pathname.slice(1);
    if (url.href === sdk) {
      await route.fulfill({ contentType: "text/javascript",
        headers: { "access-control-allow-origin": origin }, body: mock });
    } else if (url.origin === origin && sources.has(name)) {
      await route.fulfill({ contentType: name.endsWith(".html") ? "text/html" : "text/javascript",
        body: await readFile(new URL("../" + name, import.meta.url), "utf8") });
    } else {
      unexpected.push(url.href);
      await route.abort();
    }
  });
  const newPage = async () => {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    return page;
  };
  const a = await newPage(), b = await newPage();
  const editor = origin + "/encrypted-editor-test.html";
  const status = (page, text) => page.getByRole("status").filter({ hasText: text }).waitFor();
  const access = async (page, action, expected, passphrase = phrase) => {
    await page.locator("#phrase").fill(passphrase);
    await page.locator(`#access button[value="${action}"]`).click();
    await status(page, expected);
  };
  await a.goto(editor);
  await b.goto(editor);
  const sentinel = { "lift-journal-v1": "fictional original workouts",
    ["lift-journal-private-v1:" + owner]: "fictional original backup",
    ["lift-journal-private-v2:" + owner + ":head"]: "fictional original head" };
  await a.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value);
  }, sentinel);
  await access(a, "create", "Fictional workspace created");
  await access(b, "create", "Stopped:");
  await access(a, "open", "Unable to unlock", "wrong fictional passphrase");
  await Promise.all([access(a, "open", "Unlocked revision 1"), access(b, "open", "Unlocked revision 1")]);

  const set = (page, name) => page.locator(`#sets [name="${name}"]`).first();
  const edit = async (page, weight, reps, done) => {
    await set(page, "weight").fill(weight);
    await set(page, "reps").fill(reps);
    await set(page, "done").setChecked(done);
  };
  await edit(a, "22.5", "12", false);
  await edit(b, "30", "6", true);
  const started = performance.now();
  await Promise.all([a.click("#save"), b.click("#save")]);
  await Promise.all([status(a, /Saved encrypted revision 2|Another tab/), status(b, /Saved encrypted revision 2|Another tab/)]);
  t.diagnostic("Two concurrent saves settled in " + Math.round(performance.now() - started) +
    " ms with two fictional sets on this Chromium runner.");
  const aWon = (await a.textContent("#status")).includes("Saved encrypted revision 2");
  const winner = aWon ? a : b, loser = aWon ? b : a;
  const committed = aWon ? { weight: "22.5", reps: "12", done: false } : { weight: "30", reps: "6", done: true };
  await status(loser, "Another tab saved a newer revision");
  await winner.reload();
  await access(winner, "open", "Unlocked revision 2");
  assert.equal(await set(winner, "weight").inputValue(), committed.weight);
  assert.equal(await set(winner, "reps").inputValue(), committed.reps);
  assert.equal(await set(winner, "done").isChecked(), committed.done);

  await edit(winner, "40", "3", true);
  await winner.evaluate(() => {
    window.originalEditorPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = () => { throw new DOMException("Injected quota failure", "QuotaExceededError"); };
  });
  await winner.click("#save");
  await status(winner, "Injected quota failure");
  await winner.evaluate(() => { IDBObjectStore.prototype.put = window.originalEditorPut; });

  for (const action of ["lock", "switch", "signout"]) {
    await winner.evaluate(() => window.testAuth.pause());
    await winner.click("#save");
    await winner.waitForFunction(() => window.verificationWaiting);
    if (action === "lock") await winner.click("#lock");
    else await winner.evaluate(action => window.testAuth.change(action === "switch" ? "fictional-admin" : null), action);
    await winner.evaluate(() => window.testAuth.resume());
    await status(winner, action === "lock" ? "Pending edits discarded" : "Account changed");
    assert.equal(await winner.locator("#sets fieldset").count(), 0);
    if (action !== "lock") {
      await access(winner, "open", action === "switch" ? "No fictional workspace for this account" :
        "Account verification changed or failed");
      await winner.evaluate(() => window.testAuth.change("fictional-owner"));
    }
    await access(winner, "open", "Unlocked revision 2");
    assert.equal(await set(winner, "weight").inputValue(), committed.weight);
    await edit(winner, "40", "3", true);
  }
  // Abort after IndexedDB accepts the put request and before the transaction commits.
  await winner.evaluate(() => {
    IDBObjectStore.prototype.put = function (...args) {
      const request = window.originalEditorPut.apply(this, args);
      request.addEventListener("success", () => document.querySelector("#lock").click());
      return request;
    };
  });
  await winner.click("#save");
  await status(winner, "Pending edits discarded");
  await winner.evaluate(() => { IDBObjectStore.prototype.put = window.originalEditorPut; });
  await access(winner, "open", "Unlocked revision 2");
  assert.equal(await set(winner, "weight").inputValue(), committed.weight);
  await winner.click("#lock");
  await access(winner, "previous", "Previous revision 1 is read-only");
  assert.equal(await set(winner, "weight").inputValue(), "20");
  assert.equal(await winner.locator("#save").isDisabled(), true);
  await winner.click("#lock");
  await access(winner, "open", "Unlocked revision 2");

  const [download] = await Promise.all([winner.waitForEvent("download"), winner.click("#export")]);
  const raw = await readFile(await download.path(), "utf8");
  const expected = fictionalWorkoutData();
  Object.assign(expected.sessions.rehearsal.exercises[0].sets[0], committed);
  assert.deepEqual(await openVault({ userId: owner, passphrase: phrase, encryptedRecord: raw }), expected);

  const recovery = await newPage();
  const restoreURL = origin + "/encrypted-restore-test.html";
  const file = { name: "fictional-editor-export.json", mimeType: "application/json", buffer: Buffer.from(raw) };
  const restoreAction = async (action, message) => {
    await recovery.fill("#phrase", phrase);
    await recovery.click(`#restore button[value="${action}"]`);
    await status(recovery, message);
  };
  await recovery.goto(restoreURL);
  await recovery.setInputFiles("#backup", file);
  await restoreAction("validate", "Backup verified");
  await restoreAction("save", "Isolated copy saved");
  const copyId = await recovery.inputValue("#copy-id");
  await recovery.reload();
  await recovery.setInputFiles("#backup", file);
  await recovery.fill("#copy-id", copyId);
  await restoreAction("reopen", "Reopened and matched the original encrypted file");
  assert.deepEqual(await recovery.evaluate(() => Object.fromEntries(Object.entries(localStorage))), sentinel);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});
