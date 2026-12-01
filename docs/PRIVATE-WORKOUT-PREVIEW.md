# Integrated private workout preview

Run `python3 -m http.server 8008 --bind 127.0.0.1` from this branch. In a fresh Chrome profile, open `http://127.0.0.1:8008/private-workout-preview.html` and use the test-account link. Create a fictional workspace with a separate preview passphrase, then unlock. The preview has searchable, paged History, favorite movements, a set editor, a read-only previous-revision view, and a Stage 6B-format backup download. The export uses the passphrase entered for that file. It can be verified and reopened through the linked encrypted restore rehearsal.

The preview generates fictional data and uses a separate IndexedDB database. The legacy app and prior rehearsal databases have no integration with this preview. The Base64 codec used by the existing vault and restore paths keeps the same file format and parameters; its validation no longer uses recursive matching on large input.

## Offline and account rules

- Creation and unlock require online Supabase identity verification. The verified workspace receives a fixed, in-memory two-hour session. Its deadline is measured against both wall time and elapsed time. Saving, reconnecting and resuming do not extend it. Start a fresh online unlock before leaving for the gym.
- A Chromium visibility or freeze event, or the **Pause** button, hides and removes private UI content and drops references to the key and decrypted state. During that same tab's session, the passphrase reopens the latest committed revision, including offline. The selected workout opens again. A device's screen-lock behavior depends on whether the OS and browser deliver these events. The preview does not reliably detect a physical screen lock in every environment.
- Explicitly ending the session, navigation, refresh, site-data loss, browser termination, or tab discard ends the grant. Committed ciphertext survives a refresh with storage intact. An unconfirmed edit can be lost, including if the tab pauses mid-save. Use the sticky Save action and wait for confirmation. If backgrounding races with an already committed transaction, the committed revision appears on resume.
- On reconnect, writes wait for verification of the same account. A rejected or stalled verification ends the grant. The auth check times out after 10 seconds of browser active time. A captive portal can leave the browser reporting online while verification is unavailable. The preview fails closed in that case rather than treating any auth failure as permission to work offline. A subsequent offline event does not bypass a required reconnect check. A delivered local sign-out or account switch ends the grant immediately.
- Server-side revocation is unavailable during an outage. A person who knows the passphrase and controls the same live browser tab can retain access until the deadline if no local account change arrives. The session key is non-extractable and the preview persists no offline authorization, plaintext edits, or passphrase. Clearing JS references does not guarantee immediate heap erasure. Local saves are never uploaded automatically.

### Production decision

Start with an explicit, device-local workout session of up to two hours, online issuance, passphrase resume after screen lock or backgrounding, and fail-closed re-verification at reconnect. Expiry and full page reload should require an online unlock for the first release. Ask the owner to approve the session length and its offline revocation exposure before production use.

If offline restart becomes a release requirement, design it as a separate trusted-device flow. A server-signed, short-lived grant should bind the account to a device credential, workspace, and expiry; the local security boundary should require user verification and unwrap data only for that workspace. A signed grant alone cannot enforce revocation while offline or reliably resist clock rollback on a compromised client. A persistent grant also needs explicit device enrollment, logout and removal semantics, an offline app shell, and review of browser and OS support. This preview does not implement persistent grants or offline page boot.

## Storage and performance

The preview derives a non-extractable AES-GCM key once per unlock using PBKDF2-SHA-256 (310,000 iterations, random 16-byte salt). Each snapshot uses a fresh random 12-byte nonce and authenticates its owner, format, and revision. It retains the current and previous ciphertext in binary form. The IndexedDB transaction compares the observed revision token and revision number and commits both records atomically. Saving still encrypts and writes the full snapshot. History indexes summaries once per unlock and renders only the current 25 rows.

The benchmark measures one run for each fixture and CPU setting. Baseline is the earlier editor's decrypt plus encrypt operations on the same data, using the corrected backup codec and excluding network verification. Preview saves include validation, serialization, encryption, and strict-durability IndexedDB transaction completion. Unlock includes a read, key derivation, decryption, and parsing. History timing measures the in-memory index; a separate browser scenario verifies actual paged rendering. Playwright/CDP 4× throttling is a renderer approximation, not a physical phone. Disk bytes and timing under real low-storage conditions vary. Quota failures are injected in Chromium to verify the prior committed revision survives.

### Chromium sample results

Times are in milliseconds. Ciphertext sizes exclude IndexedDB overhead and the second retained revision.

| Workouts / CPU | Ciphertext | IndexedDB read | Unlock | History index | Two competing saves | Five repeated saves, median / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 / normal | 0.41 MB | 5 | 75 | 11 | 44 | 13 / 25 |
| 3,000 / normal | 4.07 MB | 25 | 153 | 2 | 305 | 190 / 256 |
| 3,000 / 4× throttled | 4.07 MB | 54 | 240 | 8 | 1,291 | 727 / 863 |

An earlier benchmark measured 2,245 ms for the throttled 3,000-workout durable save. The variability and full-snapshot write cost limit conclusions about larger storage designs. The original Base64 validator exhausted Chromium's stack on the large backup. The compatible codec fix lets the same fixture open successfully.

## Regression and next acceptance

Run `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs` with Playwright installed. The browser tests use fictional data, real Web Crypto and IndexedDB, a phone-sized viewport, an injected freeze event followed by Chromium suspension and wake, and a controlled Supabase SDK. Session tests advance elapsed time through the 60-, 119- and 121-minute marks without a wall-clock wait. At the next major milestone, use one real phone to unlock online, disconnect, save and confirm a fictional set, then lock the screen and resume with the passphrase. Reconnect and refresh to verify the committed set remains. The previous backup restoration and basic durable-editing acceptance are already recorded.
