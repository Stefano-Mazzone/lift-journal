# Private iPhone Safari acceptance

Use this branch solely for the approved fictional acceptance run. It serves a small route allowlist on a loopback listener behind private Tailscale Serve. The browser requires one explicitly configured HTTPS origin and one designated fictional Supabase test email. The existing localhost path stays available separately. The test has its own HTTPS storage origin and does not load the regular app, existing vaults, or recovery pages. No app or workout content is cached by the offline notice worker.

The existing test account uses password sign-in and server-side user verification. The owner enters the password only in Safari. The configured email limits the sign-in page and is checked again against the server-verified user before accessing the workspace. Workspace ownership remains tied to the returned user ID. The email is supplied at runtime to tailnet clients that can access the test site. The existing browser publishable Supabase configuration is reused. No signup, password-reset, OAuth redirect or Supabase redirect-allowlist change is needed for this password flow. Keep public signup disabled as in the previously accepted test setup.

## Owner setup

You need one Mac, Linux, or other computer with Python 3.9+, Git and the Tailscale CLI. Keep it awake for the test. Connect that computer and the iPhone to your private tailnet. Use an otherwise unused Serve hostname for this test. On a shared tailnet, restrict access to the test computer's HTTPS port to your own authorized devices before starting.

1. Run `tailscale serve status` and `tailscale funnel status` and confirm this node has no existing Serve or Funnel configuration. Enable MagicDNS and HTTPS certificates privately if Tailscale prompts. Do not start Funnel. The `ts.net` certificate hostname may appear in public certificate transparency logs even though access stays private.
2. In Terminal on the computer, run:

   ```sh
   git clone --branch test/iphone-safari-acceptance --single-branch \
     https://github.com/Stefano-Mazzone/lift-journal.git lift-journal-iphone-test
   cd lift-journal-iphone-test
   test_host=$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
   printf 'Designated fictional test account email: '
   IFS= read -r test_email
   LJ_IPHONE_TEST_EMAIL="$test_email" python3 tools/iphone_acceptance_server.py --host "$test_host"
   ```

3. In a second Terminal, start private Serve in the foreground:

   ```sh
   tailscale serve http://127.0.0.1:8765
   ```

   The output should say the HTTPS service is available **within your tailnet**. Use the exact **Private target** printed by the Python server, ending in `/iphone-acceptance/private-workout-preview.html`. Stop if the hostname differs, Funnel is active, or Safari gives a certificate warning. Use Tailscale's trusted certificate and keep certificate checks enabled. If port 8765 is in use, pass `--port 8766` and change the Serve target to match.

4. After the test, press Ctrl-C in both terminals. Confirm `tailscale serve status` shows the test route is gone. If the local CLI kept the default HTTPS route active, remove just this test route with `tailscale serve --https=443 off` on the dedicated test node. No browser reset or workout deletion is required.

## One iPhone Safari run

1. With Tailscale and internet available, open the private target in a fresh regular Safari tab. Follow **Test account sign-in**, enter only the designated fictional account, and sign in. Safari returns to Private workouts. Choose **Create fictional history** once, using a disposable workspace passphrase, then enter it again and **Unlock**. Open the most recent **Fictional workout 300**. Its sets start unchecked on a newly created iPhone workspace.
2. Keep this Safari tab open. Use Airplane Mode and confirm Wi-Fi and cellular are off. Return to Safari and wait for the **Offline** notice. Turning off only Tailscale does not simulate internet loss. If Safari stays online or already shows the resume prompt, correct connectivity or resume the same tab before starting.
3. Note the current revision and first set values. On the first exercise, complete sets 1, 2 and 3 quickly. Lock the screen immediately after set 3 without tapping Save or waiting deliberately. Note the last status you actually saw and, if visible, which taps preceded that confirmation.
4. Wake the phone and return to the same Safari tab without refreshing. If prompted, choose **Resume workout** using the workspace passphrase. Record the recovered revision, checked sets, and weights/reps. A revision already confirmed saved must survive. Unconfirmed queued edits may also appear if they committed before suspension. Missing unconfirmed edits or no resume prompt are diagnostic observations. Do not recreate the workspace or clear site data.
5. Restore internet and Tailscale. Wait for successful re-verification, or use **Retry account verification** if offered. Reload once, unlock online, and reopen the workout. Compare the revision and values with step 4.
6. Finally, go offline again and deliberately refresh that same preview URL, or reopen it after Safari discards the tab. Expect **Private workout locked**, explaining that reconnect and unlock are needed. Safari may show its own offline page if it evicted the scoped notice worker. Record which appeared. The page should reveal no workout details or permit offline unlock after a fresh page load. Reconnect, reload, and unlock only to confirm the committed revision is still available.

Record only revision numbers, fictional set values, observed status, and whether Safari showed a resume prompt or its offline page. Missing confirmed sets, an incorrect revision, or private data exposed after cold offline reload are blockers. One successful run cannot establish queued-save reliability or performance across larger histories.

## Smallest next engineering steps

1. Keep the failed in-flight delta and queued intents separate, and replay them only against the same authorized account and a checked committed head. Surface stale-tab conflicts instead of replaying blindly. Add idempotency and interrupted-commit tests before persisting queues.
2. Scope completion checkpoints to the affected set and its weight/reps. Keep unrelated invalid inputs as a draft, with their own error state. Test rapid changes to the same set separately from multiple-set queues.
3. Benchmark a bounded, authenticated change journal against per-workout ciphertext. Keep scope limited to fictional workspaces. Require owner, workout, and parent-revision binding and one transaction that compares and advances the committed head. Test conflicts, aborts, quota, interrupted compaction, and independent recovery.
4. Keep the existing encrypted backup format readable and verify that exports reconstruct the latest committed data exactly. Run account-switch, stale revision, and backup round-trip regressions before any wider rollout. No migration belongs in this acceptance test.

## Automated checks

From this checkout, run `node --test tests/iphone-acceptance.test.mjs` for the route and host allowlist. With Playwright, Chromium and OpenSSL, run `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs`. The HTTPS browser test uses a locally pinned test certificate, the actual loopback server, an in-browser service worker, and controlled Supabase. It verifies the account allowlist, same-origin sign-in and unlock, and the locked offline-refresh notice. It does not need a Tailscale connection or real credentials.
