import { createPrivateWorkout, historyIndex, openPrivateWorkout } from "./private-workout.mjs";
import { privateWorkoutStorage } from "./encrypted-editor-storage.mjs";

const byId = id => document.getElementById(id);
const store = privateWorkoutStorage();
const access = byId("access"), workout = byId("workout"), exerciseList = byId("exercises");
const historyList = byId("history-list"), favoriteList = byId("favorite-list");
const filter = byId("filter"), phrase = byId("phrase"), backupPhrase = byId("backup-phrase");
const status = byId("status");
const pageSize = 25;
let session, pending, reverify, timer, selected, index = [], page = 0;
let reconnectRequired = false, dirty = false;
const initialActions = access.querySelectorAll("button:not([value=resume])");
const resume = access.querySelector("[value=resume]");

function warnBeforeLeaving(event) {
  event.preventDefault();
  event.returnValue = "";
}
function markDirty(value) {
  dirty = value;
  byId("edit-status").textContent = value ? "Unsaved changes" : "";
  if (value) window.addEventListener("beforeunload", warnBeforeLeaving);
  else window.removeEventListener("beforeunload", warnBeforeLeaving);
}

function setStatus(text) {
  status.textContent = text;
  if (!workout.hidden) byId("edit-status").textContent = text;
}
function updateControls() {
  const paused = !!session?.paused;
  byId("access").hidden = !!session && !paused;
  byId("access-controls").disabled = !reverify || !!pending ||
    (paused ? reconnectRequired : !navigator.onLine || !!session);
  for (const button of initialActions) button.hidden = paused;
  resume.hidden = byId("end-paused").hidden = !paused;
  const blocked = !!pending || !session || paused || reconnectRequired;
  byId("save").disabled = blocked || session.readOnly;
  byId("export").disabled = blocked || !navigator.onLine;
  for (const field of exerciseList.querySelectorAll("fieldset")) field.disabled = blocked || session.readOnly;
}
function lock(message) {
  pending?.abort();
  const closing = session;
  session = undefined;
  closing?.lock(message);
  clearTimeout(timer);
  selected = undefined;
  clearWorkspace();
  setStatus(message);
  updateControls();
}
function clearWorkspace() {
  markDirty(false);
  index = [];
  page = 0;
  phrase.value = backupPhrase.value = filter.value = "";
  historyList.replaceChildren();
  favoriteList.replaceChildren();
  exerciseList.replaceChildren();
  byId("workout-name").textContent = byId("history-count").textContent = "";
  byId("workspace").hidden = workout.hidden = true;
}
function pause() {
  if (!session || session.paused) {
    pending?.abort();
    phrase.value = "";
    return;
  }
  const hadDraft = dirty;
  pending?.abort();
  session.pause();
  clearWorkspace();
  setStatus(hadDraft ? "Paused. Unconfirmed edits may be missing. Resume from the last committed save." :
    "Paused. Enter the workspace passphrase to resume.");
  updateControls();
}
function watchExpiry() {
  clearTimeout(timer);
  timer = setTimeout(() => lock("Private session expired. Reconnect and unlock."),
    session.remainingMs);
}
async function run(message, action) {
  if (pending) return;
  const operation = new AbortController();
  pending = operation;
  setStatus(message);
  updateControls();
  try { await action(operation.signal); }
  catch (error) {
    if (!operation.signal.aborted) setStatus("Stopped: " + error.message);
  } finally {
    pending = undefined;
    updateControls();
    if (reconnectRequired && session && navigator.onLine) {
      void reconnect();
    }
  }
}

function showHistory() {
  const query = filter.value.trim().toLowerCase();
  const results = query ? index.filter(item => item.name.toLowerCase().includes(query)) : index;
  const start = page * pageSize;
  byId("history-count").textContent = results.length ?
    (start + 1) + "–" + Math.min(start + pageSize, results.length) + " of " + results.length + " workouts" :
    "No matching workouts.";
  byId("earlier").disabled = page === 0;
  byId("later").disabled = start + pageSize >= results.length;
  historyList.replaceChildren(...results.slice(start, start + pageSize).map(item => {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.name;
    button.addEventListener("click", () => { if (!pending && session) showWorkout(item.id); });
    li.append(button, " ", item.date.slice(0, 10));
    return li;
  }));
}
function showWorkout(id) {
  let record;
  try { record = session.data.sessions[id]; }
  catch { return; }
  selected = id;
  markDirty(false);
  byId("history").hidden = byId("favorites").hidden = true;
  byId("workout-name").textContent = record.name;
  exerciseList.replaceChildren(...record.exercises.map(exercise => {
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = exercise.name;
    group.append(legend);
    exercise.sets.forEach((set, i) => {
      const row = document.createElement("div");
      row.className = "set-row";
      const number = document.createElement("span");
      number.textContent = "Set " + (i + 1);
      row.append(number);
      for (const [name, title] of [["weight", "Weight (" + session.data.unit + ")"], ["reps", "Reps"], ["done", "Completed"]]) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        label.append(title, input);
        input.name = name;
        if (name === "done") {
          input.type = "checkbox";
          input.checked = set.done;
        } else {
          input.inputMode = name === "weight" ? "decimal" : "numeric";
          input.value = set[name];
          input.required = true;
        }
        row.append(label);
      }
      group.append(row);
    });
    return group;
  }));
  workout.hidden = false;
  byId("workout-name").tabIndex = -1;
  byId("workout-name").focus();
  updateControls();
}
function activate(opened) {
  session = opened;
  reconnectRequired = false;
  opened.signal.addEventListener("abort", () => {
    if (session === opened) lock(opened.signal.reason.message);
  }, { once: true });
  renderWorkspace(opened);
  watchExpiry();
}
function renderWorkspace(opened) {
  index = historyIndex(opened.data);
  favoriteList.replaceChildren(...opened.data.favoriteMovements.map(name => {
    const li = document.createElement("li");
    li.textContent = name;
    return li;
  }));
  byId("workspace").hidden = false;
  byId("history").hidden = false;
  byId("favorites").hidden = true;
  showHistory();
  if (selected && Object.hasOwn(opened.data.sessions, selected)) showWorkout(selected);
}
access.addEventListener("submit", event => {
  event.preventDefault();
  if (!reverify || pending || document.hidden) return;
  const passphrase = phrase.value;
  phrase.value = "";
  const action = event.submitter?.value;
  if (session?.paused && !reconnectRequired) {
    void run("Resuming private workout…", async signal => {
      await session.resume({ passphrase, offline: !navigator.onLine, signal });
      if (signal.aborted) return;
      renderWorkspace(session);
      setStatus("Resumed revision " + session.revision + ".");
    });
    return;
  }
  if (session || !navigator.onLine) return;
  void run("Verifying account and encrypted workspace…", async signal => {
    const args = { store, reverify, passphrase, signal };
    if (action === "create") {
      await createPrivateWorkout(args);
      if (!signal.aborted) setStatus("Fictional history created. Enter the passphrase again to unlock.");
      return;
    }
    const opened = await openPrivateWorkout({ ...args, previous: action === "previous" });
    if (signal.aborted) { opened.lock(); return; }
    activate(opened);
    setStatus("Unlocked revision " + opened.revision + (opened.readOnly ? " (read-only)." : "."));
  });
});
workout.addEventListener("submit", event => {
  event.preventDefault();
  if (!session || pending || reconnectRequired || session.readOnly || !selected) return;
  const exercises = Array.from(exerciseList.children, group => Array.from(group.querySelectorAll("div"), row => ({
    weight: row.querySelector("[name=weight]").value,
    reps: row.querySelector("[name=reps]").value,
    done: row.querySelector("[name=done]").checked
  })));
  const offline = !navigator.onLine;
  void run("Saving encrypted revision…", async signal => {
    const revision = await session.save({ id: selected, exercises, offline, signal });
    if (!signal.aborted) {
      markDirty(false);
      setStatus("Saved encrypted revision " + revision + (offline ? " offline on this device." : "."));
    }
  });
});
byId("backup").addEventListener("submit", event => {
  event.preventDefault();
  if (!session || pending || !navigator.onLine || reconnectRequired) return;
  const passphrase = backupPhrase.value;
  backupPhrase.value = "";
  void run("Preparing encrypted backup…", async signal => {
    const raw = await session.exportBackup(passphrase, signal);
    if (signal.aborted) return;
    const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "lift-journal-private-preview-backup.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("Encrypted Stage 6B backup downloaded.");
  });
});
function navigate(show) {
  if (pending || (dirty && !window.confirm("Discard unsaved set edits?"))) return;
  markDirty(false);
  selected = undefined;
  exerciseList.replaceChildren();
  byId("workout-name").textContent = "";
  workout.hidden = true;
  byId("history").hidden = show !== "history";
  byId("favorites").hidden = show !== "favorites";
}
byId("show-history").onclick = byId("back-to-history").onclick = () => navigate("history");
byId("show-favorites").onclick = () => navigate("favorites");
workout.addEventListener("input", () => markDirty(true));
byId("earlier").onclick = () => { page--; showHistory(); };
byId("later").onclick = () => { page++; showHistory(); };
filter.oninput = () => { page = 0; showHistory(); };
byId("lock").onclick = byId("end-paused").onclick = () => lock("Private workspace locked.");
byId("pause").onclick = pause;
document.addEventListener("freeze", pause);
window.addEventListener("pagehide", () => lock("Private workspace locked on navigation."));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pause();
  else if (session) {
    try { session.checkExpiry(); }
    catch { /* The session clears private content on expiry. */ }
  }
});
window.addEventListener("storage", event => {
  if (event.key === null || event.key === "lift-journal-auth-test-v1") lock("Account session changed. Unlock again.");
});
function reconnect() {
  if (!session || pending || !navigator.onLine || !reconnectRequired) return;
  return run("Rechecking account after reconnect…", async signal => {
    await session.reconnect(signal);
    if (signal.aborted) return;
    reconnectRequired = false;
    watchExpiry();
    setStatus(session.paused ? "Account reverified. Enter the passphrase to resume." :
      "Account reverified. Local saves remain on this device.");
  });
}
window.addEventListener("offline", () => {
  pending?.abort();
  setStatus(session && !reconnectRequired ? (session.paused ? "Offline. Enter the passphrase to resume." :
    "Offline. This unlocked workspace can save locally until it locks.") : "Offline. Reconnect to verify the account.");
  updateControls();
});
window.addEventListener("online", () => {
  if (session) reconnectRequired = true;
  const settling = pending;
  settling?.abort();
  updateControls();
  if (!settling) void reconnect();
  else setStatus("Waiting to reverify the account after reconnect…");
});

async function init() {
  const config = window.LIFT_JOURNAL_AUTH;
  if (!["127.0.0.1", "localhost"].includes(location.hostname) ||
      !config?.testLoginEnabled || config.signupEnabled || !config.url || !config.publishableKey) {
    setStatus("Private preview requires localhost and the test account configuration.");
    return;
  }
  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm");
    const client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: "lift-journal-auth-test-v1", persistSession: true, autoRefreshToken: true,
        detectSessionInUrl: false, flowType: "pkce" }
    });
    let account;
    client.auth.onAuthStateChange((event, active) => {
      const next = active?.user?.id;
      if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && account && next !== account))
        lock("Account changed. Unlock again.");
      account = next;
    });
    reverify = async signal => {
      if (!navigator.onLine) throw Error("Reconnect to verify the account.");
      const { data, error } = await client.auth.getUser();
      signal?.throwIfAborted();
      if (error || !data?.user?.id) throw Error("Sign in as the workspace owner.");
      if (account && data.user.id !== account) {
        lock("Account changed. Unlock again.");
        account = data.user.id;
        throw Error("Account changed.");
      }
      account = data.user.id;
      return account;
    };
    setStatus(navigator.onLine ? "Create or unlock a fictional workspace." :
      "Create or unlock a fictional workspace after reconnecting to verify the account.");
    updateControls();
  } catch { setStatus("Test account service unavailable. Reconnect and reload."); }
}
void init();
