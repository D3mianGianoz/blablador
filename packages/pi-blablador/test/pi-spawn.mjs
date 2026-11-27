// Spawn the real `pi` CLI once and collect its `--mode json` stream. Shared by the live suite
// (behaviour.mjs) and the offline spawn test (abort.test.mjs), which points PI_BIN at a stub.
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
export const FAST = "blablador/alias-fast";

// A 429 backoff on a throttled alias can sit past 10s, and a settle slower than this would be
// reported as a stuck process, so the grace has to outlast the throttle, not just the model.
export const KILL_GRACE_MS = 30_000;

// shortcut: graceMs is a parameter only so the SIGKILL escalation is testable in milliseconds
// instead of 30s; every real call uses the shipped grace.
// shortcut: timeoutMs (5 min) is a suite watchdog so a hung pi — stalled network, stuck backoff —
// fails CI instead of hanging it forever; raise it if a legitimate group ever needs more.
export async function run({
	prompt,
	model = FAST,
	attachments = [],
	args = [],
	env = {},
	killAfterMs,
	graceMs = KILL_GRACE_MS,
	timeoutMs = 300_000,
}) {
	const child = spawn(
		// Read at call time, not at import: the offline test sets PI_BIN after this module loads.
		process.env.PI_BIN ?? "pi",
		[
			"--no-extensions", "-e", repo, "--model", model, "--no-session", "--mode", "json",
			...args, "-p", ...attachments, prompt,
		],
		{ cwd: repo, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
	);
	let out = "";
	let err = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	child.stderr.on("data", (chunk) => (err += chunk));
	// SIGINT, then SIGKILL if it is still alive graceMs later: an ignored interrupt would hang the
	// suite instead of failing it, so the hard kill is an assertion, not cleanup.
	let hardKill = false;
	let timedOut = false;
	let grace;
	const watchdog = setTimeout(() => {
		timedOut = true;
		child.kill("SIGKILL");
	}, timeoutMs);
	const timer =
		killAfterMs &&
		setTimeout(() => {
			child.kill("SIGINT");
			grace = setTimeout(() => {
				hardKill = true;
				child.kill("SIGKILL");
			}, graceMs);
		}, killAfterMs);
	const [code, signal] = await new Promise((resolve) => child.on("close", (c, sig) => resolve([c, sig])));
	clearTimeout(timer);
	clearTimeout(grace);
	clearTimeout(watchdog);
	const events = out
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => {
			try {
				return [JSON.parse(line)];
			} catch {
				return [];
			}
		});
	const messages = events.filter((event) => event.type === "message_end").map((event) => event.message);
	return {
		events,
		messages,
		code,
		signal,
		err,
		out,
		hardKill,
		timedOut,
		aborted: !!events.find((event) => event.type === "agent_settled")?.aborted,
	};
}
