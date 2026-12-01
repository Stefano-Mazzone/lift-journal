# Integrated private workout preview

Run `python3 -m http.server 8008 --bind 127.0.0.1` from this branch. In a fresh Chrome profile, open `http://127.0.0.1:8008/private-workout-preview.html` and use the test-account link. Create a fictional workspace with a separate preview passphrase, then unlock. The preview has searchable, paged History, favorite movements, a set editor, a read-only previous-revision view, and a Stage 6B-format backup download. The export uses the passphrase entered for that file. It can be verified and reopened through the linked encrypted restore rehearsal.

The preview generates fictional data and uses a separate IndexedDB database. The legacy app and prior rehearsal databases have no integration with this preview. The Base64 codec used by the existing vault and restore paths keeps the same file format and parameters; its validation no longer uses recursive matching on large input.

## Offline and account rules

- Creation and unlock require online Supabase identity verification. The verified workspace receives a fixed, in-memory two-hour session. Its deadline is measured against both wall time and elapsed time. Saving, reconnecting and resuming do not extend it. Start a fresh online unlock before leaving for the gym.
- A Chromium visibility or freeze event, or **Pause**, immediately clears private UI content. Already submitted completion checkpoints may finish if the browser keeps running; the key and decrypted state are released when that work settles. Explicitly ending the session, expiry, or account invalidation cancels the pending operation. During that same tab's session, the passphrase reopens the latest committed revision, including offline. The selected workout opens again. A device's screen-lock behavior depends on whether the OS and browser deliver these events. The preview does not reliably detect a physical screen lock in every environment.
- Explicitly ending the session, navigation, refresh, site-data loss, browser termination, or tab discard ends the grant. Committed ciphertext survives a refresh with storage intact. Completing or uncompleting a set starts a checkpoint with the current weights and reps. Unsaved numeric edits also have an explicit Save action. The status stays pending until IndexedDB completes. If suspension or OS termination stops the transaction, the last committed revision remains available. If the transaction won the race, resume reads it from storage. Unsubmitted or unconfirmed changes may be lost.
- On reconnect, writes wait for verification of the same account. Temporary errors and timeouts retain the original session deadline and make **Retry account verification** available. A confirmed account rejection or mismatch ends the grant. The auth check times out after 10 seconds of browser active time. A captive portal can leave the browser reporting online while verification is unavailable. The preview fails closed in that case rather than treating any auth failure as permission to work offline. A subsequent offline event does not bypass a required reconnect check. A delivered local sign-out or account switch ends the grant immediately.
- Server-side revocation is unavailable during an outage. A person who knows the passphrase and controls the same live browser tab can retain access until the deadline if no local account change arrives. The session key is non-extractable and the preview persists no offline authorization, plaintext edits, or passphrase. Clearing JS references does not guarantee immediate heap erasure. Local saves are never uploaded automatically.

### Production decision

Start with an explicit, device-local workout session of up to two hours, online issuance, passphrase resume after screen lock or backgrounding, and fail-closed re-verification at reconnect. Expiry and full page reload should require an online unlock for the first release. Ask the owner to approve the session length and its offline revocation exposure before production use.

If offline restart becomes a release requirement, design it as a separate trusted-device flow. A server-signed, short-lived grant should bind the account to a device credential, workspace, and expiry; the local security boundary should require user verification and unwrap data only for that workspace. A signed grant alone cannot enforce revocation while offline or reliably resist clock rollback on a compromised client. A persistent grant also needs explicit device enrollment, logout and removal semantics, an offline app shell, and review of browser and OS support. This preview does not implement persistent grants or offline page boot.

## Checkpoint tradeoffs

Only one IndexedDB write runs at a time. While it runs, later completion events replace the queued snapshot with the newest form state. Ordinary numeric edits stay dirty until included in a checkpoint. A failed save keeps editable input in the foreground. If the UI was already concealed, resume shows the last committed snapshot and the pause message calls out uncertainty. Identical retry inputs check the committed head without producing another revision. No save depends on unload.

Each checkpoint still rewrites the encrypted workspace and retains one previous revision. This preserves the existing encrypted format, resume rules and backup compatibility, but its write amplification is significant for a 4 MB history. For broader integration, favor a bounded encrypted change journal or per-workout ciphertext records. A journal should atomically compare and advance a workspace head with each authenticated delta, bind owner, workout, sequence and base revision, and include all pending changes when producing an encrypted backup. Before adopting it, fixture-test interrupted compaction, replay and rollback, quota during compaction, and conflicts between a stale tab and a compacting tab. This branch does not create a new persistence format.

## Storage and performance

The preview derives a non-extractable AES-GCM key once per unlock using PBKDF2-SHA-256 (310,000 iterations, random 16-byte salt). Each snapshot uses a fresh random 12-byte nonce and authenticates its owner, format, and revision. It retains the current and previous ciphertext in binary form. The IndexedDB transaction compares the observed revision token and revision number and commits both records atomically. Saving still encrypts and writes the full snapshot. History indexes summaries once per unlock and renders only the current 25 rows.

The benchmark measures one run for each fixture and CPU setting. Baseline is the earlier editor's decrypt plus encrypt operations on the same data, using the corrected backup codec and excluding network verification. Preview saves include validation, serialization, encryption, and strict-durability IndexedDB transaction completion. Unlock includes a read, key derivation, decryption, and parsing. History timing measures the in-memory index; a separate browser scenario verifies actual paged rendering. Playwright/CDP 4× throttling is a renderer approximation, not a physical phone. Disk bytes and timing under real low-storage conditions vary. Quota failures are injected in Chromium to verify the prior committed revision survives.

### Chromium sample results

Times are in milliseconds. Ciphertext sizes exclude IndexedDB overhead and the second retained revision.

| Workouts / CPU | Ciphertext | IndexedDB read | Unlock | History index | Two competing saves | Five repeated saves, median / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 / normal | 0.41 MB | 2 | 64 | 11 | 42 | 18 / 22 |
| 3,000 / normal | 4.07 MB | 14 | 97 | 2 | 300 | 168 / 225 |
| 3,000 / 4× throttled | 4.07 MB | 40 | 239 | 9 | 868 | 555 / 758 |

An earlier benchmark measured 2,245 ms for the throttled 3,000-workout durable save. The variability and full-snapshot write cost limit conclusions about larger storage designs. The original Base64 validator exhausted Chromium's stack on the large backup. The compatible codec fix lets the same fixture open successfully.

## Regression and next acceptance

Run `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs` with Playwright installed. The browser tests use fictional data, real Web Crypto and IndexedDB, a phone-sized viewport, an injected freeze event followed by Chromium suspension and wake, and a controlled Supabase SDK. Session tests advance elapsed time through the 60-, 119- and 121-minute marks without a wall-clock wait. At the next major milestone, use one real phone to unlock online, disconnect, save and confirm a fictional set, then lock the screen and resume with the passphrase. Reconnect and refresh to verify the committed set remains. The previous backup restoration and basic durable-editing acceptance are already recorded.
