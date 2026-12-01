import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateWorkout, openPrivateWorkout } from "../private-workout.mjs";

const minute = 60_000;
const owner = "fictional-owner";
const passphrase = "fictional offline session phrase";

async function setup() {
  let row;
  const state = { wall: 0, monotonic: 0, owner, authCalls: 0 };
  const store = {
    read: async () => structuredClone(row),
    create: async record => { row = structuredClone(record); },
    save: async (expected, current, signal, beforeWrite) => {
      signal.throwIfAborted();
      assert.equal(row.current.sealed, expected.current.sealed);
      beforeWrite();
      row = structuredClone({ owner, current, previous: row.current });
    }
  };
  const signal = new AbortController().signal;
  const args = { store, signal, passphrase, count: 3,
    reverify: async () => { state.authCalls++; return state.owner; },
    now: () => state.wall, monotonic: () => state.monotonic };
  await createPrivateWorkout(args);
  const session = await openPrivateWorkout(args);
  return { session, state, store, signal };
}

test("same-tab offline resume at 60 and 119 minutes preserves committed edits without extending the deadline", async () => {
  const { session, state, store, signal } = await setup();
  const calls = state.authCalls;
  for (const time of [60, 119]) {
    session.pause();
    assert.throws(() => session.data, /paused/);
    state.wall = state.monotonic = time * minute;
    await session.resume({ passphrase, offline: true, signal });
    const exercises = session.data.sessions["workout-0"].exercises.map(exercise => structuredClone(exercise.sets));
    exercises[0][0].weight = String(time);
    await session.save({ id: "workout-0", exercises, offline: true, signal });
  }
  assert.equal((await store.read()).current.revision, 3);
  assert.equal(state.authCalls, calls);
  session.pause();
  state.wall = 121 * minute;
  await assert.rejects(session.resume({ passphrase, offline: true, signal }), /expired/);
  assert.equal((await store.read()).current.revision, 3);
});

test("elapsed time still ends the session when the wall clock moves backward", async () => {
  const { session, state, signal } = await setup();
  session.pause();
  state.wall = -minute;
  state.monotonic = 120 * minute;
  await assert.rejects(session.resume({ passphrase, offline: true, signal }), /expired/);
});

test("reconnect to another account permanently invalidates the paused grant", async () => {
  const { session, state, signal } = await setup();
  session.pause();
  state.owner = "fictional-admin";
  await assert.rejects(session.reconnect(signal), /Account changed/);
  state.owner = owner;
  await assert.rejects(session.resume({ passphrase, offline: true, signal }), /verification failed/);
});

test("pausing a pending offline save leaves the committed revision available for resume", async () => {
  const { session, store, signal } = await setup();
  const save = store.save;
  let release, reached;
  const reachedStore = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  store.save = async (...args) => {
    reached();
    await gate;
    await save(...args);
  };
  const exercises = session.data.sessions["workout-0"].exercises.map(exercise => structuredClone(exercise.sets));
  exercises[0][0].weight = "80";
  const pending = session.save({ id: "workout-0", exercises, offline: true, signal });
  await reachedStore;
  session.pause();
  release();
  await assert.rejects(pending, { name: "AbortError" });
  await session.resume({ passphrase, offline: true, signal });
  assert.equal(session.revision, 1);
  assert.equal(session.data.sessions["workout-0"].exercises[0].sets[0].weight, "20");
});
