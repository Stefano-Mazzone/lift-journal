import test from "node:test";
import assert from "node:assert/strict";
import { sealVault, openVault } from "../stage6b-vault-core.mjs";
import { createCompartment, commitCompartment, compartmentKeys } from "../stage6c2-private-storage.mjs";
import { validateEncryptedBackup, restoreEncryptedBackup, reopenEncryptedRestore } from "../encrypted-restore.mjs";
import { encryptedRestoreDestination } from "../encrypted-restore-storage.mjs";

const owner = "fictional-owner";
const passphrase = "fictional recovery test phrase";
const date = "2026-11-18T12:00:00.000Z";
const data = {
  unit: "kg",
  sessions: { workout: {
    name: "Fictional workout", day: 0, month: "2026-11", started: date, finished: date,
    exercises: [{ name: "Goblet Squat", sets: [{ weight: "20", reps: "10", done: true }] }]
  } },
  favoriteMovements: ["Goblet Squat"],
  movementVideoLinks: { "Goblet Squat": "https://example.invalid/movement" },
  customPlan: { days: [["Workout A", [{ name: "Goblet Squat", sets: 1 }]]] },
  program: { index: 0, number: 1, started: date, history: [] },
  schedule: { slot: { date: "2026-11-18", day: 0 } },
  weekdays: [1, 3, 5],
  nutrition: { goal: 2000, entries: { "2026-11-18": [{ name: "Fictional meal", kcal: 300 }] } },
  running: { days: 3, logs: [{ date: "2026-11-18", distance: 5 }] },
  trainerProfile: { minutes: 30 },
  futureField: { notes: "Unrecognized fields survive intact." }
};
const v1 = await sealVault({ userId: owner, passphrase, data });
const active = new Map([
  ["lift-journal-v1", JSON.stringify(data)],
  ["lift-journal-private-v1:" + owner, v1],
  ["lift-journal-sync-device-owner-v1", JSON.stringify({
    version: 1, userId: owner, state: "active", createdAt: date, updatedAt: date
  })]
]);
const storage = { getItem: key => active.get(key) ?? null, setItem: (key, value) => active.set(key, value) };
const args = { storage, userId: owner, passphrase, reverify: async () => owner,
  locks: { request: (_key, _options, callback) => callback() } };
const first = await createCompartment(args);
const keys = compartmentKeys(owner);
const exportCompartment = () => ({
  format: "lift-journal-private-v2-test", exported: date,
  head: storage.getItem(keys.head), slots: keys.slots.map(key => storage.getItem(key))
});
const initial = exportCompartment();
await commitCompartment({ ...args, data, expectedData: data, expectedHeadRaw: first.headRaw });
const archive = exportCompartment();
const originals = [...active];

function setup(raw = JSON.stringify(archive)) {
  const copies = new Map([["existing", { id: "existing", owner, raw: v1 }]]);
  const destination = {
    async add(record) {
      assert.equal(copies.has(record.id), false);
      copies.set(record.id, structuredClone(record));
    },
    async read(id) { return structuredClone(copies.get(id)); }
  };
  return { copies, args: { raw, passphrase, reverify: async () => owner, destination } };
}

for (const [label, raw, revision] of [
  ["Stage 6B", v1, null], ["Stage 6C2 first revision", JSON.stringify(initial), 1],
  ["Stage 6C2 two slots", JSON.stringify(archive), 2]
]) {
  test(label + " restores original encrypted bytes and independently reopens all fields", async () => {
    const { copies, args } = setup(raw);
    assert.equal((await validateEncryptedBackup(args)).revision, revision);
    assert.equal(copies.size, 1);
    const saved = await restoreEncryptedBackup(args);
    assert.deepEqual(saved.summary, {
      format: revision === null ? "Stage 6B" : "Stage 6C2", revision,
      unit: "kg", workouts: 1, favorites: 1, meals: 1, runs: 1
    });
    assert.deepEqual(await reopenEncryptedRestore({ ...args, id: saved.id }), saved.summary);
    const stored = copies.get(saved.id).raw;
    assert.equal(stored, raw);
    const envelope = JSON.parse(stored);
    const sealed = revision === null ? stored : JSON.parse(envelope.slots[JSON.parse(envelope.head).slot]).sealed;
    assert.deepEqual(await openVault({ userId: owner, passphrase, encryptedRecord: sealed }), data);
    assert.deepEqual(copies.get("existing"), { id: "existing", owner, raw: v1 });
    assert.deepEqual([...active], originals);
  });
}

function changeSlot(index, edit) {
  const slots = [...archive.slots];
  const slot = JSON.parse(slots[index]);
  edit(slot);
  slots[index] = JSON.stringify(slot);
  return JSON.stringify({ ...archive, slots });
}
function corruptVault(raw) {
  const record = JSON.parse(raw);
  const encoded = record.cipher.data;
  record.cipher.data = (encoded[0] === "A" ? "B" : "A") + encoded.slice(1);
  return JSON.stringify(record);
}
const index = JSON.parse(archive.head).slot;

for (const [label, overrides, error] of [
  ["incorrect passphrase", { passphrase: "incorrect fictional passphrase" }, /Unable to unlock/],
  ["wrong account", { reverify: async () => "fictional-admin" }, /another account/],
  ["missing account", { reverify: async () => null }, /verified account/],
  ["corrupted v1 ciphertext", { raw: corruptVault(v1) }, /Unable to unlock/],
  ["corrupted previous ciphertext", { raw: changeSlot(1 - index, slot => {
    slot.sealed = corruptVault(slot.sealed);
  }) }, /Unable to unlock/],
  ["malformed JSON", { raw: "{" }, /malformed JSON/],
  ["unsupported v1 version", { raw: JSON.stringify({ ...JSON.parse(v1), version: 10 }) }, /Unsupported/],
  ["unsupported export format", { raw: '{"format":"lift-journal-v1"}' }, /Unsupported/],
  ["incomplete compartment", { raw: JSON.stringify({ ...archive, slots: [] }) }, /incomplete/],
  ["stale selected slot", { raw: changeSlot(index, slot => { slot.revision--; }) }, /Stale/],
  ["interrupted later slot", { raw: changeSlot(1 - index, slot => { slot.revision += 2; }) }, /interrupted/],
  ["wrong slot owner", { raw: changeSlot(index, slot => { slot.ownerId = "fictional-admin"; }) }, /another account/],
  ["invalid decrypted training data", { raw: await sealVault({ userId: owner, passphrase,
    data: { unit: "kg", sessions: { bad: { exercises: [null] } } }
  }) }, /malformed/],
  ["unavailable storage", { destination: encryptedRestoreDestination(null) }, /storage is unavailable/],
  ["quota error", { destination: { async add() { throw new DOMException("Quota exceeded", "QuotaExceededError"); } } }, /Quota exceeded/],
  ["interrupted write", { destination: { async add() { throw new DOMException("Transaction interrupted", "AbortError"); } } }, /interrupted/]
]) {
  test(label + " leaves the existing data and test copies unchanged", async () => {
    const { copies, args } = setup();
    const prior = [...copies];
    await assert.rejects(restoreEncryptedBackup({ ...args, ...overrides }), error);
    assert.deepEqual([...copies], prior);
    assert.deepEqual([...active], originals);
  });
}

test("account switching during verification prevents any write", async () => {
  const { copies, args } = setup();
  let calls = 0;
  await assert.rejects(restoreEncryptedBackup({
    ...args, reverify: async () => (++calls === 1 ? owner : "fictional-admin")
  }), /account changed/);
  assert.equal(copies.size, 1);
  assert.deepEqual([...active], originals);
});

test("independent reopen rejects wrong account, wrong passphrase and a mismatched original", async () => {
  const { copies, args } = setup();
  const { id } = await restoreEncryptedBackup(args);
  const before = [...copies];
  await assert.rejects(reopenEncryptedRestore({ ...args, id, reverify: async () => "fictional-admin" }), /No restored copy/);
  await assert.rejects(reopenEncryptedRestore({ ...args, id, passphrase: "wrong" }), /Unable to unlock/);
  await assert.rejects(reopenEncryptedRestore({ ...args, id, raw: v1 }), /do not match/);
  assert.deepEqual([...copies], before);
  assert.deepEqual([...active], originals);
});

test("rejects unencrypted metadata and an impossible slot pointer without storing either", async () => {
  const { copies, args } = setup();
  for (const raw of [
    JSON.stringify({ ...JSON.parse(v1), plaintext: "fictional data outside the envelope" }),
    '{"ownerId":"ignored fictional plaintext",' + v1.slice(1),
    JSON.stringify({ ...archive, slots: [...archive.slots].reverse(),
      head: JSON.stringify({ ...JSON.parse(archive.head), slot: 1 - index }) })
  ]) {
    await assert.rejects(restoreEncryptedBackup({ ...args, raw }), /unexpected fields|metadata is incomplete|JSON encoding/);
  }
  assert.equal(copies.size, 1);
  assert.deepEqual([...active], originals);
});
