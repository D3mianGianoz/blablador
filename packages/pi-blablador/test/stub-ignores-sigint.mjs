#!/usr/bin/env node
// Stands in for a `pi` that never dies on SIGINT, so the escalation to SIGKILL has something to
// escalate against. The pi arguments it is handed are irrelevant, so they are ignored on purpose.
process.on("SIGINT", () => {});
// Mortal on purpose, and this is the whole reason it exits by itself: a stub that only dies when
// the caller kills it outlives the test run with the inherited stdout pipe still open, so a removed
// escalation hangs the suite instead of failing it (measured: node --test never returned). Exiting
// here means the worst case is a red assertion, not a wedged runner. 5s is far past the 300ms
// grace under test, so the SIGKILL path still wins whenever it exists.
setTimeout(() => process.exit(7), 5_000);
