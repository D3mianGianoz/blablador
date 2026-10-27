// The one part of the abort handling that needs no token and no API: what happens when `pi`
// ignores the interrupt. Without the escalation the suite would hang forever instead of failing,
// and that is exactly the failure a CI run would notice last.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { run } from "./pi-spawn.mjs";

const stub = fileURLToPath(new URL("./stub-ignores-sigint.mjs", import.meta.url));

// If the escalation ever disappears, this test's natural failure mode is hanging forever; the
// ceiling turns that into a red run. 7s sits just past the stub's 5s self-exit + overhead, so a
// removed escalation still fails as a red assertion (hardKill=false), not a timeout.
test("a pi that ignores SIGINT is hard-killed, not waited on", { timeout: 7_000 }, async () => {
	// graceMs is shortened so the escalation costs 300ms here instead of the shipped 30s; the
	// constant itself is one line above the call site in pi-spawn.mjs.
	// killAfterMs waits out node's own startup: interrupt the stub before it registers its handler
	// and the default SIGINT action wins (measured here: 50ms -> SIGINT kills it, 400ms -> the
	// grace escalates), which would fail this test without anything being wrong.
	process.env.PI_BIN = stub;
	try {
		const stuck = await run({ prompt: "ignored", killAfterMs: 1_500, graceMs: 300 });
		assert.equal(stuck.hardKill, true, "SIGINT was ignored, so the grace must escalate");
		assert.equal(stuck.signal, "SIGKILL");
		assert.equal(stuck.aborted, false, "a killed process never reports a settled abort");
	} finally {
		delete process.env.PI_BIN;
	}
});
