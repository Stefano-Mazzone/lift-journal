import { openVault, sealVault, vaultStorageKey } from "./stage6b-vault-core.mjs";

export function fictionalWorkoutData() {
  return {
    unit: "kg",
    sessions: { rehearsal: {
      name: "Fictional strength workout", day: 0, month: "2026-11",
      started: "2026-11-18T12:00:00.000Z", finished: "2026-11-18T13:00:00.000Z",
      exercises: [{ name: "Goblet Squat", sets: [
        { weight: "20", reps: "10", done: true }, { weight: "20", reps: "8", done: false }
      ] }]
    } },
    favoriteMovements: ["Goblet Squat"],
    program: { index: 0, number: 1, history: [] },
    schedule: { fictional: { day: 0, date: "2026-11-18" } },
    nutrition: { entries: { "2026-11-18": [{ name: "Fictional meal", kcal: 300 }] } },
    running: { logs: [{ distance: 3 }] },
    trainerProfile: { minutes: 30 }
  };
}

async function ownerFor(reverify, signal, expected) {
  signal?.throwIfAborted();
  const owner = await reverify();
  signal?.throwIfAborted();
  vaultStorageKey(owner);
  if (expected !== undefined && expected !== owner) throw Error("Account changed. Unlock again.");
  return owner;
}

async function sealRevision(owner, passphrase, revision, data) {
  const sealed = await sealVault({ userId: owner, passphrase, data: {
    unit: data.unit, sessions: {}, editor: { format: "isolated-editor-v1", revision, data }
  } });
  return { revision, sealed };
}

async function openRevision(owner, passphrase, record) {
  if (!Number.isSafeInteger(record?.revision) || record.revision < 1)
    throw Error("Encrypted editor revision is missing or damaged.");
  const { editor } = await openVault({ userId: owner, passphrase, encryptedRecord: record.sealed });
  const sets = editor?.data?.sessions?.rehearsal?.exercises?.[0]?.sets;
  if (editor?.format !== "isolated-editor-v1" || editor.revision !== record.revision ||
      !Array.isArray(sets) || sets.length !== 2) throw Error("Invalid encrypted editor data.");
  return editor.data;
}

export async function createEditor({ store, reverify, passphrase, signal }) {
  const owner = await ownerFor(reverify, signal);
  const current = await sealRevision(owner, passphrase, 1, fictionalWorkoutData());
  await ownerFor(reverify, signal, owner);
  await store.create({ owner, current, previous: null }, signal);
}

export async function openEditor({ store, reverify, passphrase, signal, previous = false }) {
  const owner = await ownerFor(reverify, signal);
  const entry = await store.read(owner, signal);
  if (!entry || entry.owner !== owner) throw Error("No fictional workspace for this account. Create one first.");
  const record = previous ? entry.previous : entry.current;
  if (!record && previous) throw Error("No previous committed revision is available.");
  if (previous && record.revision !== entry.current?.revision - 1)
    throw Error("Previous encrypted revision is inconsistent.");
  const data = await openRevision(owner, passphrase, record);
  await ownerFor(reverify, signal, owner);
  return { owner, current: record, data, readOnly: previous };
}

export async function saveEditor({ store, reverify, passphrase, signal, snapshot, sets }) {
  if (snapshot.readOnly) throw Error("Previous revisions are read-only.");
  const owner = await ownerFor(reverify, signal, snapshot.owner);
  // Reopen the committed ciphertext to prove the passphrase and avoid saving UI-supplied history.
  const data = await openRevision(owner, passphrase, snapshot.current);
  const existing = data.sessions.rehearsal.exercises[0].sets;
  if (!Array.isArray(sets) || sets.length !== existing.length) throw Error("Invalid set count.");
  sets.forEach(({ weight, reps, done }, index) => {
    if (typeof weight !== "string" || !/^\d{1,4}(\.\d{1,2})?$/.test(weight) ||
        typeof reps !== "string" || !/^\d{1,3}$/.test(reps) ||
        Number(reps) < 1 || typeof done !== "boolean") throw Error("Enter valid weight and repetitions for every set.");
    Object.assign(existing[index], { weight, reps, done });
  });
  const revision = snapshot.current.revision + 1;
  if (!Number.isSafeInteger(revision)) throw Error("Encrypted revision limit reached.");
  const current = await sealRevision(owner, passphrase, revision, data);
  await ownerFor(reverify, signal, owner);
  await store.save(snapshot, current, signal);
  return { owner, current, data, readOnly: false };
}

export async function exportEditorBackup({ reverify, passphrase, signal, snapshot }) {
  const owner = await ownerFor(reverify, signal, snapshot.owner);
  const data = await openRevision(owner, passphrase, snapshot.current);
  const raw = await sealVault({ userId: owner, passphrase, data });
  await ownerFor(reverify, signal, owner);
  return raw;
}
