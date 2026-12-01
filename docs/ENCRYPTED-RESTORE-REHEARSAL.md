# Encrypted backup restore rehearsal

This localhost-only page restores copies into the dedicated `lift-journal-encrypted-restore-rehearsal` IndexedDB database. Each explicit save adds a new ID using an atomic transaction. The normal app cannot open these copies through its existing storage paths. Keep the source file and passphrase separately.

## Existing formats

| Export | Structure and validation |
| --- | --- |
| Stage 6B encrypted vault and Stage 6C2 source-encrypted file | A raw JSON object with `version: 1`, `ownerId`, `kdf: { name, hash, iterations, salt }` and `cipher: { name, iv, data }`. The existing implementation requires PBKDF2-SHA-256 (310,000 iterations), a 16-byte salt, AES-GCM with a 12-byte IV and a 128-bit tag. Salt, IV, and ciphertext/tag are Base64. The verified owner ID is authenticated as part of the AES-GCM additional data. |
| Stage 6C2 encrypted compartment archive | An outer JSON object with `format: "lift-journal-private-v2-test"`, `exported`, `head` and a two-entry `slots` array. The head is a JSON string encoding `{ version: 2, ownerId, revision, slot }`. Each populated slot is a JSON string encoding `{ version: 2, ownerId, revision, sealed }`. The sealed field is itself a Stage 6B-format JSON string. At revision 1, the inactive slot is null. Later exports must contain the adjacent previous revision. Both populated slots must independently authenticate and decrypt with the same passphrase. |

The rehearsal rejects inconsistent heads, bad slots, unsupported versions and files that fail authentication. It accepts the compact or two-space JSON emitted by the shipped exporters, rejects duplicate keys and extra envelope fields, and rejects invalid UTF-8 at file selection. This prevents ignored plaintext fields from being stored with a valid ciphertext. Use the original export rather than a reserialized or hand-edited file. It leaves interrupted exports for separate review, including exports that retain a staged newer slot. A correctly formed older archive is a valid historical snapshot and can be rehearsed under its own new ID. The v2 wrapper's timestamps and revision numbers were never authenticated as part of the ciphertext. The rehearsal checks consistency but cannot independently prove recency or detect every metadata forgery.

Both formats can carry every field present in the encrypted snapshot, including custom and stock program state, schedules, nutrition, runs, favorites, movement links, settings and unknown JSON fields. The rehearsal stores the original encrypted JSON text and applies no schema upgrades or field projection. It checks the decrypted workout structure and uses the existing read-only model for summary counts. It cannot recover changes made after export, data excluded before encryption, separate browser keys such as the device owner marker or authentication session, or independently stored cloud records. Workout validation for rehearsal does not certify compatibility with every regular-app workflow.

## Run the rehearsal

Use a fresh browser profile and an unused loopback port, for example `python3 -m http.server 8008 --bind 127.0.0.1` from this checkout. Open `http://127.0.0.1:8008/encrypted-restore-test.html`. Use the linked test account page to sign in as the authorized account that owns the fictional export. Return to the restore page.

In a fresh profile, the sign-in page can verify your account while its private viewer shows that the browser is unlinked. That is expected. Return to the restore page without linking the browser. The rehearsal verifies the Supabase user against the export's owner and authenticates the encrypted contents with the passphrase. It does not need or create a device-owner marker.

1. Select the fictional encrypted export, enter its backup passphrase, and choose **Verify backup**. Compare the reported format, counts and, for Stage 6C2, revision.
2. Re-enter the passphrase and choose **Save isolated test copy**. Record the copy ID.
3. Reload, select the original file again, enter the ID and passphrase, and choose **Reopen and compare with backup**. This uses a fresh database connection, compares the stored encrypted JSON with the source, re-authenticates the ciphertext and shows the recovered counts.

Supabase identity verification is required before and after decrypting. It is separate from the encryption passphrase. Loss of that passphrase cannot be repaired by signing in. Browser storage can be evicted or cleared externally, so keep independent copies of the export. The rehearsal does not provide promotion into the active vault or regular app, and its checkout contains no links to the new workflow from the main app.

## Automated checks

Run `node --test tests/*.test.mjs`. With Playwright available to Node and system Chromium installed, use `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs` to include browser acceptance. The browser test uses the actual page, Web Crypto and IndexedDB with a controlled Supabase SDK substitute. It checks reload, independent reopen, duplicate IDs, a real transaction abort with a pending write, an injected quota error, and untouched fictional legacy and encrypted storage. Live authentication remains a separate check. Repeat steps 1–3 with an authorized test account and a genuine application-generated **fictional** export to verify the exact file and live identity path.
