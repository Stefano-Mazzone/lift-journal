import { createEditor, openEditor, saveEditor, exportEditorBackup } from "./encrypted-editor.mjs";
import { encryptedEditorStorage } from "./encrypted-editor-storage.mjs";

const get = id => document.getElementById(id);
const access = get("access"), controls = get("access-controls"), form = get("editor");
const phrase = get("phrase"), status = get("status"), lockButton = get("lock");
const fields = get("sets"), save = get("save"), exportButton = get("export");
const store = encryptedEditorStorage();
let pending, snapshot, passphrase, reverify;

function controlsState() {
  controls.disabled = !reverify || !!pending || !!snapshot;
  lockButton.disabled = !pending && !snapshot;
  save.disabled = !!pending || !snapshot || snapshot.readOnly;
  exportButton.disabled = !!pending || !snapshot;
  for (const group of fields.querySelectorAll("fieldset")) group.disabled = save.disabled;
}
function lock(message) {
  pending?.abort(Error(message));
  snapshot = passphrase = undefined;
  phrase.value = "";
  form.hidden = true;
  get("workout").textContent = "";
  fields.replaceChildren();
  status.textContent = message;
  controlsState();
}
async function run(message, operation) {
  if (pending) return;
  const task = new AbortController();
  pending = task;
  status.textContent = message;
  controlsState();
  try { await operation(task.signal); }
  catch (error) {
    if (!task.signal.aborted) status.textContent = "Stopped: " + error.message;
  } finally {
    pending = null;
    controlsState();
  }
}
function render() {
  const workout = snapshot.data.sessions.rehearsal;
  get("workout").textContent = workout.name;
  fields.replaceChildren();
  workout.exercises[0].sets.forEach((set, index) => {
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = workout.exercises[0].name + " · Set " + (index + 1);
    group.append(legend);
    for (const [name, label, pattern] of [
      ["weight", "Weight (" + snapshot.data.unit + ")", "[0-9]{1,4}([.][0-9]{1,2})?"],
      ["reps", "Repetitions", "[0-9]{1,3}"],
      ["done", "Completed", null]
    ]) {
      const input = document.createElement("input");
      input.name = name;
      if (pattern) {
        input.pattern = pattern;
        input.inputMode = name === "weight" ? "decimal" : "numeric";
        input.required = true;
        input.value = set[name];
      } else {
        input.type = "checkbox";
        input.checked = set.done;
      }
      const wrapper = document.createElement("label");
      wrapper.append(label + " ", input);
      group.append(wrapper);
    }
    fields.append(group);
  });
  form.hidden = false;
  controlsState();
}

access.addEventListener("submit", event => {
  event.preventDefault();
  if (pending || snapshot || !reverify) return;
  const entryPhrase = phrase.value;
  phrase.value = "";
  const action = event.submitter?.value;
  void run("Verifying and opening encrypted workspace…", async signal => {
    const args = { store, reverify, signal, passphrase: entryPhrase };
    if (action === "create") {
      await createEditor(args);
      if (!signal.aborted) status.textContent = "Fictional workspace created. Enter its passphrase and unlock.";
      return;
    }
    const opened = await openEditor({ ...args, previous: action === "previous" });
    if (signal.aborted) return;
    snapshot = opened;
    passphrase = entryPhrase;
    render();
    status.textContent = opened.readOnly ? "Previous revision " + opened.current.revision + " is read-only." :
      "Unlocked revision " + opened.current.revision + ".";
  });
});
form.addEventListener("submit", event => {
  event.preventDefault();
  if (pending || !snapshot || snapshot.readOnly) return;
  const sets = Array.from(fields.children, group => ({
    weight: group.querySelector('[name="weight"]').value,
    reps: group.querySelector('[name="reps"]').value,
    done: group.querySelector('[name="done"]').checked
  }));
  void run("Saving encrypted revision…", async signal => {
    const saved = await saveEditor({ store, reverify, passphrase, signal, snapshot, sets });
    if (signal.aborted) return;
    snapshot = saved;
    render();
    status.textContent = "Saved encrypted revision " + saved.current.revision + ".";
  });
});
exportButton.addEventListener("click", () => {
  if (pending || !snapshot) return;
  void run("Preparing encrypted backup…", async signal => {
    const raw = await exportEditorBackup({ reverify, passphrase, signal, snapshot });
    if (signal.aborted) return;
    const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "lift-journal-fictional-editor-revision-" + snapshot.current.revision + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = "Encrypted Stage 6B-format export requested.";
  });
});
lockButton.addEventListener("click", () => lock("Locked. Pending edits discarded."));
window.addEventListener("pagehide", () => lock("Locked on navigation."));
window.addEventListener("storage", event => {
  if (event.key === null || event.key === "lift-journal-auth-test-v1") lock("Account session changed. Unlock again.");
});

async function init() {
  const config = window.LIFT_JOURNAL_AUTH;
  if (!["localhost", "127.0.0.1"].includes(location.hostname) ||
      !config?.testLoginEnabled || config.signupEnabled || !config.url || !config.publishableKey) {
    lock("Editing rehearsal requires localhost and the test account configuration.");
    return;
  }
  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm");
    const client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: "lift-journal-auth-test-v1", persistSession: true, autoRefreshToken: true,
        detectSessionInUrl: false, flowType: "pkce" }
    });
    let account;
    client.auth.onAuthStateChange((event, session) => {
      const next = session?.user?.id;
      if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && next !== account && (pending || snapshot)))
        lock("Account changed. Unlock again.");
      account = next;
    });
    reverify = async () => {
      const { data, error } = await client.auth.getUser();
      const verified = data?.user?.id;
      if (error || !verified || (snapshot && snapshot.owner !== verified)) {
        const message = "Account verification changed or failed. Unlock again.";
        lock(message);
        throw Error(message);
      }
      account = verified;
      return account;
    };
    lock("Create or unlock a fictional workspace.");
  } catch {
    lock("Test account verification service is unavailable.");
  }
}
void init();
