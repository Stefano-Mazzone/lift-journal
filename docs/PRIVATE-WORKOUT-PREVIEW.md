# Integrated private workout preview

Run `python3 -m http.server 8008 --bind 127.0.0.1` from this branch. In a fresh Chrome profile, open `http://127.0.0.1:8008/private-workout-preview.html` and use the test-account link. Create a fictional workspace with a separate preview passphrase, then unlock. The preview has searchable, paged History, favorite movements, a set editor, a read-only previous-revision view, and a Stage 6B-format backup download. The export uses the passphrase entered for that file. It can be verified and reopened through the linked encrypted restore rehearsal.

The preview generates fictional data and uses a separate IndexedDB database. The legacy app and prior rehearsal databases have no integration with this preview. The Base64 codec used by the existing vault and restore paths keeps the same file format and parameters; its validation no longer uses recursive matching on large input.

## Offline and account rules

- Creation and unlock require online Supabase identity verification. Successful verification allows the already unlocked tab to save locally while Chromium reports offline, for up to 15 minutes from unlock or the last successful reconnect. The limit is a prototype policy. The lease and non-extractable key live in memory only.
- Lock, navigation, expiry, or a delivered sign-out/account-change event clears private state and aborts pending operations. A transaction that committed first stays committed. Refreshing offline cannot unlock; the preview intentionally has no offline app-shell installation or persistent authorization.
- The reconnect handler cancels pending work and blocks writes until the same account is verified. Failed verification locks the workspace. An online service error does not grant an offline session. The browser cannot learn of a server-side revocation during an outage. Local edits remain local after reconnection, with no automatic cloud sync.
- Approve the production session lifetime, the tradeoff between continuity and unavailable revocation, long workout and screen-lock behavior, and any offline cold-start design before expanding the policy. Earlier owner acceptance of restoration and durable editing does not need to be repeated.

## Storage and performance

The preview derives a non-extractable AES-GCM key once per unlock using PBKDF2-SHA-256 (310,000 iterations, random 16-byte salt). Each snapshot uses a fresh random 12-byte nonce and authenticates its owner, format, and revision. It retains the current and previous ciphertext in binary form. The IndexedDB transaction compares the observed revision token and revision number and commits both records atomically. Saving still encrypts and writes the full snapshot. History indexes summaries once per unlock and renders only the current 25 rows.

The benchmark measures one run for each fixture and CPU setting. Baseline is the earlier editor's decrypt plus encrypt operations on the same data, using the corrected backup codec and excluding network verification. Preview saves include validation, serialization, encryption, and strict-durability IndexedDB transaction completion. Unlock includes a read, key derivation, decryption, and parsing. History timing measures the in-memory index; a separate browser scenario verifies actual paged rendering. Playwright/CDP 4× throttling is a renderer approximation, not a physical phone. Disk bytes and timing under real low-storage conditions vary. Quota failures are injected in Chromium to verify the prior committed revision survives.

### Chromium sample results

Times are in milliseconds. Ciphertext sizes exclude IndexedDB overhead and the second retained revision.

| Workouts / CPU | Ciphertext | Prior save crypto | Create | IndexedDB read | Unlock | History index | Durable save | Two concurrent saves |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 300 / normal | 0.41 MB | 145 | 94 | 4 | 70 | 12 | 14 | 25 |
| 3,000 / normal | 4.07 MB | 259 | 347 | 14 | 98 | 2 | 157 | 320 |
| 3,000 / 4× throttled | 4.07 MB | 1,291 | 393 | 39 | 226 | 11 | 544 | 668 |

A separate run measured 2,245 ms for the throttled 3,000-workout durable save. The variability and full-snapshot write cost limit conclusions about larger storage designs. The original Base64 validator exhausted Chromium's stack on the large backup. The compatible codec fix lets the same fixture open successfully.

## Regression and next acceptance

Run `LJ_BROWSER_TESTS=1 LJ_CHROMIUM_BIN="$(command -v chromium)" node --test tests/*.test.mjs` with Playwright installed. The browser tests use fictional data, real Web Crypto and IndexedDB, and a controlled Supabase SDK. At the next major milestone, one real-device pass should verify the new behavior: unlock online, disconnect, save one fictional set, reconnect, and confirm the saved revision after reload. The previous backup restoration and basic durable-editing acceptance are already recorded.
