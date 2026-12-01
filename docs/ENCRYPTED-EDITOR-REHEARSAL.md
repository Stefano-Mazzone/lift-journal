# Encrypted workout editor rehearsal

The editor is a localhost-only page for a built-in fictional workout. It never reads or writes the active Lift Journal vault, legacy device storage, or the restore rehearsal database. An existing authorized test account is required. Device linking is unnecessary.

## Run in a fresh Chrome profile

From the task checkout, run `python3 -m http.server 8008 --bind 127.0.0.1`. Open `http://127.0.0.1:8008/encrypted-editor-test.html`, then use the test-account link and sign in on the same origin. Return to the editor, create a fictional workspace with a separate test passphrase, and unlock it. Edit either set's weight, repetitions or completion, save, then reload and unlock to check the revision. The previous committed revision opens read-only. To rehearse recovery, download an encrypted snapshot and use it in `encrypted-restore-test.html` on the same origin. The export contains only committed state and uses the Stage 6B backup format.

## Storage and recovery

Each account's isolated IndexedDB record contains current and previous ciphertext. A save authenticates the old ciphertext with the active passphrase, applies only the validated set edits to the full snapshot, and encrypts the new revision. The revision is bound inside the authenticated ciphertext. Supabase identity is reverified before writing. The transaction reads and compares the expected revision and ciphertext, then atomically updates current and previous. IndexedDB serializes competing writes. The UI reports the save only after transaction completion and asks a stale tab to reopen. The transaction requests strict durability where supported.

Lock, navigation, and account changes discard the pending edit and invalidate in-flight operations. A transaction already committed before a lock remains committed. Previous revisions never overwrite the current workspace. Browser eviction or origin storage loss can remove both revisions, so an independently stored encrypted export is required for recovery beyond the browser. Neither an account sign-in nor an older snapshot can recover a lost passphrase.

The rehearsal encrypts a whole small snapshot and performs online account checks for every save. The browser regression measures this fixture only. Representative history sizes, slow devices, browser storage pressure, and offline authorization still need evaluation before any general storage decision. Whole-database rollback is outside the local revision check. No full-app migration or promotion is implemented.

## Verification

Run `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs` with Node 22+, Playwright and Chromium. The Chromium suite uses mocked Supabase identity with real browser cryptography and storage. It covers a two-tab race, refresh and reopen, quota failure, abort after a put request, manual lock, sign-out, account switching, previous-revision access and recovery of a genuine editor export. Production and mobile devices are outside these runs.

Minimum owner acceptance is one pass in real Chrome with an authorized test account and a fictional export produced by the existing Stage 6C2 app. Restore and independently reopen the export, then use the isolated editor to save one set, reload, and verify that the previous revision opens read-only. Use the on-page controls for the test credentials and passphrases. The automated suite covers repetitive failure paths.
