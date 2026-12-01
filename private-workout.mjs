import { fictionalWorkoutData } from "./encrypted-editor.mjs";
import { sealVault, vaultStorageKey } from "./stage6b-vault-core.mjs";

export const OFFLINE_WINDOW_MS = 120 * 60 * 1000;
export class VerificationUnavailable extends Error {}
const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const movements = ["Goblet Squat", "Lat Pulldown", "Dumbbell Bench Press",
  "Romanian Deadlift", "Seated Cable Row", "Dumbbell Curl"];

export function fictionalHistory(count = 300) {
  if (!Number.isInteger(count) || count < 1 || count > 5000) throw Error("Invalid fictional history size.");
  const data = fictionalWorkoutData();
  data.sessions = Object.fromEntries(Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 18 - index * 2)).toISOString();
    return ["workout-" + index, {
      name: "Fictional workout " + (count - index), day: index % 3, month: date.slice(0, 7),
      started: date, finished: date,
      exercises: movements.map((name, movement) => ({ name, sets: Array.from({ length: 4 }, (_, set) => ({
        weight: String(20 + (index + movement) % 28 * 2.5), reps: String(12 - set), done: true
      })) }))
    }];
  }));
  data.favoriteMovements = movements.slice(0, 3);
  return data;
}

export function historyIndex(data) {
  return Object.entries(data.sessions).map(([id, workout]) => ({
    id, name: workout.name, date: workout.scheduledDate || workout.started
  })).sort((a, b) => b.date.localeCompare(a.date));
}

function aad(owner, revision) {
  return encoder.encode(JSON.stringify(["lift-journal-private-workout-v1", owner, revision]));
}

async function derive(passphrase, salt) {
  if (typeof passphrase !== "string" || passphrase.length < 12 || passphrase.length > 1024)
    throw Error("Use a fictional workspace passphrase of 12 to 1024 characters.");
  const input = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: 310000, salt },
    input, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encrypt(key, owner, revision, data) {
  const bytes = encoder.encode(JSON.stringify(data));
  if (bytes.length > MAX_SNAPSHOT_BYTES) throw Error("Private snapshot exceeds the prototype size limit.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(owner, revision) },
    key, bytes);
  // An immutable random revision token also serves as the storage CAS identifier.
  return { revision, sealed: crypto.randomUUID(), iv, ciphertext };
}

async function decrypt(key, owner, record) {
  if (!Number.isSafeInteger(record?.revision) || record.revision < 1 ||
      !(record.iv instanceof Uint8Array) || record.iv.length !== 12 ||
      !(record.ciphertext instanceof ArrayBuffer) ||
      record.ciphertext.byteLength > MAX_SNAPSHOT_BYTES + 16) throw Error("Damaged private revision.");
  let bytes;
  try {
    bytes = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: record.iv, additionalData: aad(owner, record.revision)
    }, key, record.ciphertext);
  } catch {
    throw Error("Cannot unlock this revision. Check the passphrase and archive integrity.");
  }
  const data = JSON.parse(decoder.decode(bytes));
  if (!data?.sessions || !["kg", "lb"].includes(data.unit)) throw Error("Invalid private snapshot.");
  return data;
}

async function verified(reverify, signal, expected) {
  const timeout = AbortSignal.timeout(10000);
  const request = signal ? AbortSignal.any([signal, timeout]) : timeout;
  request.throwIfAborted();
  let abort;
  let owner;
  try {
    owner = await Promise.race([
      new Promise((_, reject) => {
        abort = () => reject(request.reason);
        request.addEventListener("abort", abort, { once: true });
      }),
      reverify(request)
    ]);
    request.throwIfAborted();
  } catch (error) {
    if (timeout.aborted && !signal?.aborted)
      throw new VerificationUnavailable("Account verification timed out.");
    throw error;
  } finally {
    request.removeEventListener("abort", abort);
  }
  vaultStorageKey(owner);
  if (expected !== undefined && owner !== expected) throw Error("Account changed. Unlock again.");
  return owner;
}

export async function createPrivateWorkout({ store, reverify, passphrase, signal, count, startIncomplete = false }) {
  const owner = await verified(reverify, signal);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await derive(passphrase, salt);
  const data = fictionalHistory(count);
  if (startIncomplete) {
    const workout = data.sessions["workout-0"];
    workout.finished = null;
    for (const exercise of workout.exercises) {
      for (const set of exercise.sets) set.done = false;
    }
  }
  const current = { ...await encrypt(key, owner, 1, data), salt };
  await verified(reverify, signal, owner);
  await store.create({ owner, current, previous: null }, signal);
}

// The key belongs to this in-memory session only. All authorization ends on lock or expiry.
export async function openPrivateWorkout({ store, reverify, passphrase, signal, previous = false,
  now = Date.now, monotonic = () => performance.now(), windowMs = OFFLINE_WINDOW_MS }) {
  const owner = await verified(reverify, signal);
  async function read(passphrase, signal) {
    const stored = await store.read(owner, signal);
    if (stored?.owner !== owner) throw Error("Create a fictional workspace for this account first.");
    const record = previous ? stored.previous : stored.current;
    if (!(record?.salt instanceof Uint8Array) || record.salt.length !== 16)
      throw Error(previous ? "No previous revision available." : "Damaged key metadata.");
    const cryptoKey = await derive(passphrase, record.salt);
    return { current: record, key: cryptoKey, data: await decrypt(cryptoKey, owner, record) };
  }
  let { current, key, data } = await read(passphrase, signal);
  await verified(reverify, signal, owner);
  const lifetime = new AbortController();
  const deadline = now() + windowMs;
  const monotonicDeadline = monotonic() + windowMs;
  let visibility = new AbortController();
  let writing = false;
  let verificationPending = false;
  function lock(reason = "Private workspace locked.") {
    key = data = current = null;
    lifetime.abort(Error(reason));
  }
  function requireActive() {
    if (now() >= deadline || monotonic() >= monotonicDeadline)
      lock("Private session expired. Reconnect and unlock.");
    lifetime.signal.throwIfAborted();
  }
  function requireUnlocked() {
    requireActive();
    if (!key) throw Error("Private workspace is paused. Enter its passphrase to resume.");
  }
  async function confirmOnline(signal) {
    requireActive();
    try { await verified(reverify, signal, owner); }
    catch (error) {
      if (error instanceof VerificationUnavailable) verificationPending = true;
      else if (!signal.aborted) lock("Account verification failed. Unlock again online.");
      throw error;
    }
    requireActive();
    verificationPending = false;
  }
  return {
    get data() { requireUnlocked(); return data; },
    get revision() { requireUnlocked(); return current.revision; },
    get paused() { return !key; },
    get remainingMs() { return Math.max(0, Math.min(deadline - now(), monotonicDeadline - monotonic())); },
    get signal() { return lifetime.signal; },
    readOnly: previous,
    lock,
    checkExpiry: requireActive,
    pause() {
      visibility.abort();
      visibility = new AbortController();
      key = data = current = null;
    },
    async resume({ passphrase, offline, signal }) {
      requireActive();
      if (key || writing) throw Error("Wait for the previous operation to settle.");
      if (offline && verificationPending) throw new VerificationUnavailable("Reconnect and verify the account first.");
      const operation = AbortSignal.any([lifetime.signal, visibility.signal, signal]);
      if (!offline) await confirmOnline(operation);
      const opened = await read(passphrase, operation);
      if (!offline) await confirmOnline(operation);
      requireActive();
      operation.throwIfAborted();
      ({ current, key, data } = opened);
    },
    async reconnect(signal) {
      await confirmOnline(AbortSignal.any([lifetime.signal, signal]));
    },
    async save({ id, exercises, offline, signal }) {
      requireUnlocked();
      if (previous || writing) throw Error("This workspace cannot accept another save.");
      if (offline && verificationPending) throw new VerificationUnavailable("Reconnect and verify the account first.");
      const visibleSession = visibility.signal;
      const operation = AbortSignal.any([lifetime.signal, visibleSession, signal]);
      writing = true;
      try {
        if (!offline) await confirmOnline(operation);
        operation.throwIfAborted();
        const workout = Object.hasOwn(data.sessions, id) && data.sessions[id];
        if (!workout || exercises.length !== workout.exercises.length) throw Error("Choose a valid workout.");
        const updated = workout.exercises.map((exercise, index) => {
          if (exercises[index].length !== exercise.sets.length) throw Error("Invalid number of sets.");
          return { ...exercise, sets: exercise.sets.map((set, setIndex) => {
            const { weight, reps, done } = exercises[index][setIndex];
            if (typeof weight !== "string" || !/^\d{1,4}(\.\d{1,2})?$/.test(weight) ||
                typeof reps !== "string" || !/^\d{1,3}$/.test(reps) || typeof done !== "boolean")
              throw Error("Enter a valid weight and repetition count.");
            return { ...set, weight, reps, done };
          }) };
        });
        if (JSON.stringify(updated) === JSON.stringify(workout.exercises)) {
          const latest = await store.read(owner, operation);
          requireUnlocked();
          operation.throwIfAborted();
          if (latest?.current?.sealed !== current.sealed || latest.current.revision !== current.revision)
            throw Error("Another tab saved a newer revision. Lock and reopen to review it.");
          return current.revision;
        }
        const nextData = { ...data, sessions: { ...data.sessions, [id]: { ...workout, exercises: updated } } };
        const revision = current.revision + 1;
        if (!Number.isSafeInteger(revision)) throw Error("Revision limit reached.");
        const next = { ...await encrypt(key, owner, revision, nextData), salt: current?.salt };
        requireActive();
        operation.throwIfAborted();
        await store.save({ owner, current }, next, operation, requireUnlocked);
        // If the caller was interrupted after transaction completion, reconcile
        // this still-unlocked session with the committed head before another edit.
        if (!lifetime.signal.aborted && !visibleSession.aborted) {
          data = nextData;
          current = next;
        }
        return revision;
      } finally {
        writing = false;
      }
    },
    async exportBackup(passphrase, signal) {
      requireUnlocked();
      const operation = AbortSignal.any([lifetime.signal, visibility.signal, signal]);
      await confirmOnline(operation);
      const result = await sealVault({ userId: owner, passphrase, data });
      await confirmOnline(operation);
      return result;
    }
  };
}
