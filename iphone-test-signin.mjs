const form = document.getElementById("signin");
const controls = document.getElementById("signin-controls");
const status = document.getElementById("signin-status");
const email = document.getElementById("test-email");
const password = document.getElementById("test-password");
const test = window.LIFT_JOURNAL_IPHONE_TEST;
const config = window.LIFT_JOURNAL_AUTH;

async function start() {
  if (location.protocol !== "https:" || location.origin !== test?.origin || !test.email ||
      !config?.testLoginEnabled || config.signupEnabled) {
    status.textContent = "Use the approved private HTTPS test address.";
    return;
  }
  try {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/+esm");
    const client = createClient(config.url, config.publishableKey, {
      auth: { storageKey: "lift-journal-auth-test-v1", persistSession: true, autoRefreshToken: true,
        detectSessionInUrl: false, flowType: "pkce" }
    });
    controls.disabled = false;
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const address = email.value.trim().toLowerCase();
      const secret = password.value;
      password.value = "";
      if (address !== test.email) {
        status.textContent = "Use the designated fictional test account.";
        return;
      }
      controls.disabled = true;
      status.textContent = "Signing in…";
      try {
        const { error } = await client.auth.signInWithPassword({ email: address, password: secret });
        if (error) throw error;
        const verified = await client.auth.getUser();
        if (verified.error || verified.data?.user?.email?.toLowerCase() !== test.email) {
          await client.auth.signOut({ scope: "local" });
          throw Error("Unexpected account");
        }
        location.replace("./private-workout-preview.html");
      } catch {
        status.textContent = "Could not verify the test account. Check the connection and try again.";
      } finally {
        controls.disabled = false;
      }
    });
  } catch {
    status.textContent = "Test account service unavailable. Reconnect and reload.";
  }
}
void start();
