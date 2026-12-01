import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const host = "fictional-device.fictional-tailnet.ts.net";
const email = "fictional-owner@example.invalid";
const origin = "https://" + host;
const prefix = "/iphone-acceptance/";
const preview = origin + prefix + "private-workout-preview.html";
const require = createRequire(import.meta.url);

async function backend(t) {
  const child = spawn("python3", ["tools/iphone_acceptance_server.py", "--host", host, "--port", "0"], {
    cwd: root, env: { ...process.env, LJ_IPHONE_TEST_EMAIL: email }, stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([
    once(lines, "line"),
    once(child, "exit").then(([code]) => { throw Error("Test backend exited with code " + code); })
  ]);
  lines.close();
  return new URL(line.split(" ").at(-1)).origin;
}

test("private phone backend serves only the explicit host and route allowlist", { timeout: 5000 }, async t => {
  const local = await backend(t);
  assert.equal((await fetch(local + "/health")).status, 200);
  assert.equal((await fetch(local + prefix + "private-workout-preview.html")).status, 421);
  // Node fetch may replace a caller-supplied Host header, so use node:http for the proxy contract.
  const { get } = await import("node:http");
  async function proxied(path) {
    return new Promise((resolve, reject) => {
      get(local + path, { headers: { host } }, response => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { body += chunk; });
        response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
      }).on("error", reject);
    });
  }
  const page = await proxied(prefix + "private-workout-preview.html");
  assert.equal(page.status, 200);
  assert.match(page.body, /iphone-acceptance-config\.js/);
  assert.match(page.body, /iphone-test-signin\.html/);
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal(page.headers["cache-control"], "no-store");
  for (const path of ["/", "/.git/config", prefix + "index.html", prefix + "private-preview.html",
    prefix + "tests/fixtures/lift-journal-backup-sample.json", prefix + "%2e%2e%2findex.html"]) {
    assert.equal((await proxied(path)).status, 404, path);
  }
  assert.equal((await proxied(prefix + "iphone-acceptance-config.js")).status, 200);
});

test("approved HTTPS origin signs in only the designated fixture and returns a locked offline refresh notice", {
  skip: process.env.LJ_BROWSER_TESTS !== "1" && "set LJ_BROWSER_TESTS=1", timeout: 40_000
}, async t => {
  const local = await backend(t);
  const certDir = await mkdtemp(join(tmpdir(), "lift-journal-iphone-test-"));
  t.after(() => rm(certDir, { recursive: true, force: true }));
  const key = join(certDir, "key.pem"), cert = join(certDir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=" + host, "-addext", "subjectAltName=DNS:" + host, "-keyout", key, "-out", cert],
    { stdio: "ignore" });
  const { request } = await import("node:http");
  const certificate = await readFile(cert);
  const pin = createHash("sha256").update(new X509Certificate(certificate).publicKey.export({
    type: "spki", format: "der"
  })).digest("base64");
  const proxy = createServer({ key: await readFile(key), cert: certificate }, (incoming, response) => {
    const upstream = request(local + incoming.url, { method: incoming.method, headers: { host: incoming.headers.host } },
      result => { response.writeHead(result.statusCode, result.headers); result.pipe(response); });
    upstream.on("error", () => response.destroy());
    upstream.end();
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  const { chromium } = require("playwright");
  const browser = await chromium.launch({
    executablePath: process.env.LJ_CHROMIUM_BIN,
    args: ["--no-proxy-server", `--host-resolver-rules=MAP ${host} 127.0.0.1:${proxy.address().port}`,
      "--ignore-certificate-errors-spki-list=" + pin]
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  let signInRequests = 0;
  await context.route("https://cdn.jsdelivr.net/**", route => route.fulfill({
    contentType: "text/javascript", headers: { "access-control-allow-origin": origin },
    body: `export function createClient(url, key, options) {
      const storageKey = options.auth.storageKey;
      return {auth: {
        async signInWithPassword({email}) {
          localStorage.setItem(storageKey, email);
          document.dispatchEvent(new Event("fixture-signin"));
          return {};
        },
        async getUser() {
          const email = localStorage.getItem(storageKey);
          return {data: {user: email ? {id: "fictional-owner", email} : null}};
        },
        onAuthStateChange() {},
        async signOut() { localStorage.removeItem(storageKey); }
      }};
    }`
  }));
  await context.exposeFunction("recordFixtureSignIn", () => { signInRequests++; });
  await context.addInitScript(() => {
    document.addEventListener("fixture-signin", () => window.recordFixtureSignIn());
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(preview);
  assert.equal(await page.evaluate(() => isSecureContext), true);
  await page.getByRole("link", { name: "Test account sign-in" }).click();
  async function signIn(address) {
    await page.fill("#test-email", address);
    await page.fill("#test-password", "disposable fictional password");
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await signIn("unexpected@example.invalid");
  await page.getByRole("status").filter({ hasText: "Use the designated fictional test account" }).waitFor();
  assert.equal(signInRequests, 0);
  await page.evaluate(() => localStorage.setItem("lift-journal-auth-test-v1", "unexpected@example.invalid"));
  await page.goto(preview);
  await page.fill("#phrase", "fictional phone test phrase");
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "designated workspace test account" }).waitFor();
  assert.equal(await page.locator("#workspace").isHidden(), true);
  await page.getByRole("link", { name: "Test account sign-in" }).click();
  await signIn(email);
  await page.waitForURL(preview);
  assert.equal(signInRequests, 1);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const phrase = "fictional phone test phrase";
  await page.fill("#phrase", phrase);
  await page.getByRole("button", { name: "Create fictional history" }).click();
  await page.getByRole("status").filter({ hasText: "Fictional history created" }).waitFor();
  await page.fill("#phrase", phrase);
  await page.getByRole("button", { name: "Unlock", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Unlocked revision 1" }).waitFor();
  await page.getByRole("button", { name: "Fictional workout 300", exact: true }).click();
  assert.equal(await page.locator("[name=done]:checked").count(), 0);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole("heading", { name: "Private workout locked" }).waitFor();
  assert.match(await page.locator("body").innerText(), /Reconnect, reload, and unlock/);
  assert.equal(await page.locator("#workspace").count(), 0);
});
