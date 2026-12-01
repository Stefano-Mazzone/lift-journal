// Standalone rehearsal. This module has no access to the app's storage keys.
import { openVault, vaultStorageKey, VAULT_VERSION } from "./stage6b-vault-core.mjs";
import { buildReadOnlyPrivateAppModel } from "./stage6c3a-readonly-model.mjs";

export const MAX_RESTORE_BYTES = 65 * 1024 * 1024;
const v2Format = "lift-journal-private-v2-test";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function parse(raw) {
  if (typeof raw !== "string" || !raw) throw Error("Encrypted backup is incomplete.");
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw Error("Encrypted backup contains malformed JSON."); }
  // The shipped exporters write compact JSON or two-space indentation.
  // Reject duplicate keys and ignored plaintext instead of persisting them.
  const trimmed = raw.trim();
  if (trimmed !== JSON.stringify(parsed) && trimmed !== JSON.stringify(parsed, null, 2))
    throw Error("Encrypted backup does not match the exported JSON encoding.");
  return parsed;
}

function requireFields(record, fields) {
  if (!object(record) || Object.keys(record).length !== fields.length ||
      !fields.every(field => Object.hasOwn(record, field))) {
    throw Error("Encrypted backup metadata contains missing or unexpected fields.");
  }
}

function vault(raw, owner) {
  const record = parse(raw);
  if (!object(record) || record.version !== VAULT_VERSION)
    throw Error("Unsupported encrypted vault version.");
  if (record.ownerId !== owner) throw Error("Backup belongs to another account.");
  requireFields(record, ["version", "ownerId", "kdf", "cipher"]);
  requireFields(record.kdf, ["name", "hash", "iterations", "salt"]);
  requireFields(record.cipher, ["name", "iv", "data"]);
  return raw;
}

function readArchive(raw, owner) {
  if (typeof raw !== "string" || raw.length > MAX_RESTORE_BYTES ||
      new Blob([raw]).size > MAX_RESTORE_BYTES) throw Error("Encrypted backup exceeds the size limit.");
  const archive = parse(raw);
  if (!object(archive)) throw Error("Encrypted backup must be a JSON object.");
  if (!Object.hasOwn(archive, "format")) {
    return { format: "Stage 6B", revision: null, active: vault(raw, owner), previous: null };
  }
  if (archive.format !== v2Format) throw Error("Unsupported encrypted backup format.");
  requireFields(archive, ["format", "exported", "head", "slots"]);
  const head = parse(archive.head);
  if (!object(head) || head.version !== 2) throw Error("Unsupported compartment head version.");
  requireFields(head, ["version", "ownerId", "revision", "slot"]);
  if (head.ownerId !== owner) throw Error("Backup belongs to another account.");
  if (!Number.isSafeInteger(head.revision) || head.revision < 1 || head.revision > 1_000_000_000 ||
      head.slot !== (head.revision - 1) % 2 || !Array.isArray(archive.slots) || archive.slots.length !== 2 ||
      typeof archive.exported !== "string" || !Number.isFinite(Date.parse(archive.exported)) ||
      new Date(archive.exported).toISOString() !== archive.exported) {
    throw Error("Compartment backup metadata is incomplete or invalid.");
  }
  function readSlot(index, revision) {
    const slot = parse(archive.slots[index]);
    if (!object(slot) || slot.version !== 2) throw Error("Unsupported compartment slot version.");
    requireFields(slot, ["version", "ownerId", "revision", "sealed"]);
    if (slot.ownerId !== owner) throw Error("Backup belongs to another account.");
    if (slot.revision !== revision) throw Error("Stale or interrupted compartment revision.");
    return vault(slot.sealed, owner);
  }
  const active = readSlot(head.slot, head.revision);
  const other = 1 - head.slot;
  if (head.revision === 1 && archive.slots[other] !== null)
    throw Error("Unexpected slot in the first compartment revision.");
  return { format: "Stage 6C2", revision: head.revision, active,
    previous: head.revision === 1 ? null : readSlot(other, head.revision - 1) };
}

async function verifyOwner(reverify, signal, expected) {
  signal?.throwIfAborted();
  const owner = await reverify();
  signal?.throwIfAborted();
  vaultStorageKey(owner);
  if (expected !== undefined && expected !== owner)
    throw Error("Verified account changed. Restore stopped.");
  return owner;
}

async function inspect(raw, passphrase, owner) {
  const archive = readArchive(raw, owner);
  async function decrypt(encryptedRecord) {
    const data = await openVault({ userId: owner, passphrase, encryptedRecord });
    return buildReadOnlyPrivateAppModel(data);
  }
  const { workouts, favorites, meals, runs, unit } = await decrypt(archive.active);
  if (archive.previous) await decrypt(archive.previous);
  return { format: archive.format, revision: archive.revision, workouts, favorites, meals, runs, unit };
}

export async function validateEncryptedBackup({ raw, passphrase, reverify, signal }) {
  const owner = await verifyOwner(reverify, signal);
  const summary = await inspect(raw, passphrase, owner);
  await verifyOwner(reverify, signal, owner);
  return summary;
}

export async function restoreEncryptedBackup({ raw, passphrase, reverify, destination, signal }) {
  const owner = await verifyOwner(reverify, signal);
  const summary = await inspect(raw, passphrase, owner);
  await verifyOwner(reverify, signal, owner);
  const id = crypto.randomUUID();
  await destination.add({ id, owner, raw }, signal);
  return { id, summary };
}

export async function reopenEncryptedRestore({ id, raw, passphrase, reverify, destination, signal }) {
  const owner = await verifyOwner(reverify, signal);
  const stored = await destination.read(id);
  if (!stored || stored.owner !== owner) throw Error("No restored copy for this account and ID.");
  if (stored.raw !== raw) throw Error("Restored bytes do not match the original backup file.");
  const summary = await inspect(stored.raw, passphrase, owner);
  await verifyOwner(reverify, signal, owner);
  return summary;
}
