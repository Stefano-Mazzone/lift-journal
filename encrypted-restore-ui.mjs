// Localhost-only UI. The SDK session is shared with the existing test account page.
import { MAX_RESTORE_BYTES, validateEncryptedBackup, restoreEncryptedBackup,
  reopenEncryptedRestore } from "./encrypted-restore.mjs";
import { encryptedRestoreDestination } from "./encrypted-restore-storage.mjs";

const get = id => document.getElementById(id);
const form = get("restore"), controls = get("controls"), status = get("status");
const fileInput = get("backup"), phrase = get("phrase"), copyId = get("copy-id"), save = get("save");
const destination = encryptedRestoreDestination();
let checkedFile = null;
let pending = null;

function reset(message) {
  pending?.abort(Error(message));
  phrase.value = "";
  checkedFile = null;
  save.disabled = true;
  status.textContent = message;
}

function describe(summary) {
  const revision = summary.revision === null ? "" : ", revision " + summary.revision;
  return summary.format + revision + " · " + summary.workouts + " workouts · " +
    summary.favorites + " favorites · " + summary.meals + " meals · " +
    summary.runs + " runs · " + summary.unit;
}

async function init() {
  const config = window.LIFT_JOURNAL_AUTH;
  if (!["127.0.0.1", "localhost"].includes(location.hostname) ||
      !config?.testLoginEnabled || config.signupEnabled || !config.url || !config.publishableKey) {
    reset("Restore rehearsal requires localhost and the test account configuration.");
    return;
  }
  try {
    const { createClient } =
      await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm");
    const client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: "lift-journal-auth-test-v1", persistSession: true,
        autoRefreshToken: true, detectSessionInUrl: false, flowType: "pkce" }
    });
    async function reverify() {
      const { data, error } = await client.auth.getUser();
      if (error || !data?.user?.id) throw Error("Sign in again as the backup owner.");
      return data.user.id;
    }
    let currentAccount;
    client.auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id;
      if (event === "SIGNED_OUT" || (currentAccount !== undefined && next !== currentAccount))
        reset("Account changed. Verify the backup again.");
      currentAccount = next;
    });
    window.addEventListener("pagehide", () => reset("Rehearsal locked on navigation."));
    fileInput.addEventListener("change", () => reset("Backup selected. Enter its passphrase."));
    controls.disabled = false;
    status.textContent = "Select an encrypted backup and verify it.";
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (pending) return;
      const file = fileInput.files[0];
      const action = event.submitter?.value ?? "validate";
      const passphrase = phrase.value;
      phrase.value = "";
      if (!file || !passphrase || file.size > MAX_RESTORE_BYTES) {
        status.textContent = "Choose a supported backup file within the size limit and enter its passphrase.";
        return;
      }
      if (action === "save" && checkedFile !== file) return;
      if (action === "reopen" && !/^[0-9a-f-]{36}$/i.test(copyId.value.trim())) {
        status.textContent = "Enter the test copy ID before reopening.";
        return;
      }
      const operation = new AbortController();
      pending = operation;
      controls.disabled = true;
      status.textContent = "Verifying account and encrypted data…";
      try {
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        const args = { raw, passphrase, reverify, destination, signal: operation.signal };
        if (action === "save") {
          const saved = await restoreEncryptedBackup(args);
          if (operation.signal.aborted) return;
          copyId.value = saved.id;
          checkedFile = null;
          status.textContent = "Isolated copy saved. Reopen it to verify. " + describe(saved.summary);
        } else if (action === "reopen") {
          const summary = await reopenEncryptedRestore({ ...args, id: copyId.value.trim() });
          if (operation.signal.aborted) return;
          status.textContent = "Reopened and matched the original encrypted file. " + describe(summary);
        } else {
          const summary = await validateEncryptedBackup(args);
          if (operation.signal.aborted) return;
          checkedFile = file;
          status.textContent = "Backup verified. No copy saved yet. " + describe(summary);
        }
      } catch (error) {
        if (!operation.signal.aborted) {
          checkedFile = null;
          status.textContent = "Rehearsal stopped: " + error.message;
        }
      } finally {
        if (pending === operation) pending = null;
        controls.disabled = false;
        save.disabled = !checkedFile;
      }
    });
  } catch {
    reset("Test account verification service is unavailable.");
  }
}

void init();
