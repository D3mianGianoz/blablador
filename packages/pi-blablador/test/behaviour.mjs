// Runs the behaviour checklist from pi's custom-provider guide against the live Blablador API.
// Needs BLABLADOR_API_TOKEN.
//
//   npm run test:live                 all groups
//   npm run test:live overflow        one group (prefix match)
//   npm run test:live image unicode   a subset
//   npm run test:live -- --list       what exists, without calling anything
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { BASE_URL, fetchLiveModels } from "blablador-core";
import { STORED_CATALOG_VERSION, buildModels } from "../blablador.ts";
import { FAST, run } from "./pi-spawn.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const PI = process.env.PI_BIN ?? "pi";
const CODE = "blablador/alias-code";
const tmp = mkdtempSync(join(tmpdir(), "blablador-test-"));
const started = performance.now();

let failed = 0;

function check(name, ok, detail = "") {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
	if (!ok) failed++;
}

const said = (message) =>
	(message?.content ?? [])
		.filter((block) => block.type === "text")
		.map((block) => block.text)
		.join("");
const assistant = ({ messages }) => messages.filter((message) => message.role === "assistant");
const last = (result) => assistant(result).at(-1) ?? {};

const tests = {
	text: {
		note: "1 call",
		run: async () => {
			const plain = await run({ prompt: "Reply with exactly: OK" });
			const reply = last(plain);
			check("ordinary text", /OK/.test(said(reply)), `said=${JSON.stringify(said(reply).slice(0, 40))}`);
			check(
				"usage accounting",
				reply.usage?.input > 0 && reply.usage.output > 0 && reply.usage.cost?.total === 0,
				`in=${reply.usage?.input} out=${reply.usage?.output} cost=${reply.usage?.cost?.total}`,
			);
		},
	},
	thinking: {
		note: "3 calls",
		run: async () => {
			// Every family takes every word since the 2026-12-22 unification, so `--thinking high`
			// is sent as high and reaches the backend; the old per-family vocabularies 400ed wrong words.
			const thought = await run({ prompt: "Reply with exactly: OK", model: CODE, args: ["--thinking", "high"] });
			const reply = last(thought);
			check(
				"thinking high is accepted as itself",
				/OK/.test(said(reply)),
				`stop=${reply.stopReason} said=${JSON.stringify(said(reply).slice(0, 40))}`,
			);
			// The strongest accepted level is the one that must produce thinking blocks; a trivial
			// prompt at "high" may skip them.
			const deepest = await run({ prompt: "Reply with exactly: OK", model: CODE, args: ["--thinking", "xhigh"] });
			check(
				"thinking xhigh returns reasoning",
				assistant(deepest).some((message) => (message.content ?? []).some((block) => block.type === "thinking")),
			);
			// pi's `off` now sends reasoning_effort "none" everywhere: gpt-oss 400ed it before the
			// 2026-12-22 unification (AGENTS.md "Measured notes"). alias-fast is in FALLBACK_MODELS, so
			// one-shot model resolution always finds it — unlike a live-only alias, which pi fabricates
			// from providerModels[0] and gives alias-code's map (off:"none"). That was the red run of
			// 2026-11-27, not a missing alias; the persisted-catalog group covers the store path.
			const silent = await run({ prompt: "Reply with exactly: OK", model: FAST, args: ["--thinking", "off"] });
			const quiet = last(silent);
			check(
				"thinking off does not 400",
				/OK/.test(said(quiet)),
				`stop=${quiet.stopReason} said=${JSON.stringify(said(quiet).slice(0, 40))} err=${JSON.stringify(
					(silent.err || JSON.stringify(quiet) || "").slice(-200),
				)}`,
			);
		},
	},
	persisted: {
		note: "1 call + 1 discovery",
		run: async () => {
			// One-shot runs resolve --model before any network refresh, so a live-only alias is
			// otherwise fabricated from the fallback's first row (alias-code, qwen) and inherits its
			// effort map. Seed pi's store and prove the restored catalog is used instead.
			const live = await fetchLiveModels(process.env.BLABLADOR_API_TOKEN?.trim(), AbortSignal.timeout(15_000)).catch(
				() => undefined,
			);
			const probe = live && buildModels(live).find((model) => model.id === "alias-glm-5.3-flash");
			if (!probe) {
				console.log("NOTE  alias-glm-5.3-flash is not in the live catalog; skipping the persisted-catalog check");
				return;
			}
			const agentDir = mkdtempSync(join(tmpdir(), "blablador-agent-"));
			writeFileSync(
				join(agentDir, "models-store.json"),
				JSON.stringify({
					blablador: {
						catalogVersion: STORED_CATALOG_VERSION,
						models: [{ ...probe, provider: "blablador", baseUrl: BASE_URL }],
					},
				}),
			);
			const restored = await run({
				prompt: "Reply with exactly: OK",
				model: "blablador/alias-glm-5.3-flash",
				args: ["--thinking", "off"],
				env: { PI_CODING_AGENT_DIR: agentDir },
			});
			const reply = last(restored);
			check(
				"persisted catalog is restored before model resolution",
				!/not found for provider/.test(restored.err) && /OK/.test(said(reply)),
				`stop=${reply.stopReason} said=${JSON.stringify(said(reply).slice(0, 40))} err=${JSON.stringify(
					(restored.err || "").slice(-160),
				)}`,
			);
		},
	},
	tools: {
		note: "1 call",
		run: async () => {
			const tooled = await run({
				prompt: "Run `echo hi-from-tool` with the bash tool. Write no commentary at all.",
				args: ["-t", "bash"],
			});
			const turn = assistant(tooled).find((message) => message.stopReason === "toolUse");
			const results = tooled.events.flatMap((event) => event.toolResults ?? []);
			check("tool call round-trip", JSON.stringify(tooled.out).includes("hi-from-tool"), `text=${JSON.stringify(said(last(tooled)).slice(0, 30))}`);
			check("empty text response", turn !== undefined && said(turn) === "", `stop=${turn?.stopReason} text=${JSON.stringify(said(turn ?? {}))}`);
			check("tool result delivered", results.length > 0, `results=${results.length}`);
		},
	},
	image: {
		note: "1 call",
		run: async () => {
			const png = join(tmp, "red.png");
			writeFileSync(png, png64x64Red());
			const vision = await run({
				prompt: "What is the dominant colour of this image? One word.",
				attachments: [`@${png}`],
				model: CODE,
			});
			check("image input", /red/i.test(said(last(vision))), JSON.stringify(said(last(vision)).slice(0, 40)));
		},
	},
	unicode: {
		note: "1 call",
		run: async () => {
			const text = "🐍 Ω 你好 café e\u0301";
			const uni = await run({ prompt: `Copy this line exactly, nothing else: ${text}` });
			check("unicode round-trip", said(last(uni)).includes(text), JSON.stringify(said(last(uni)).slice(0, 60)));
		},
	},
	overflow: {
		note: "1 call, uploads ~0.7 MB",
		run: async () => {
			const big = join(tmp, "big.txt");
			writeFileSync(big, "word ".repeat(140_000));
			const overflow = await run({ prompt: "Reply with OK.", attachments: [`@${big}`] });
			const compacted = overflow.events.some((event) => event.type === "compaction_start");
			const compactionDone = overflow.events.some((event) => event.type === "compaction_end");
			check("overflow reported as an error", /maximum context length/i.test(JSON.stringify(overflow.events)));
			check("overflow triggers compaction", compacted && compactionDone, `start=${compacted} end=${compactionDone}`);
		},
	},
	abort: {
		note: "1 call, SIGINT after 4s",
		run: async () => {
			const aborted = await run({ prompt: "Count slowly from 1 to 400, one number per line.", killAfterMs: 4_000 });
			// pi's json mode emits no agent_settled on SIGINT (checked), so the honest assertion is that
			// the CLI stops by itself: no SIGKILL fallback, and it either settles or exits on the signal.
			check(
				"abort settles on SIGINT",
				!aborted.hardKill && (aborted.aborted || aborted.signal === "SIGINT" || aborted.code === 130),
				`hard_kill=${aborted.hardKill} settled_aborted=${aborted.aborted} signal=${aborted.signal} code=${aborted.code}`,
			);
		},
	},
	catalog: {
		note: "no calls",
		run: async () => {
			const listed = await new Promise((resolve) => {
				const child = spawn(PI, ["--no-extensions", "-e", repo, "--list-models"], {
					cwd: repo,
					stdio: ["ignore", "pipe", "pipe"],
				});
				let out = "";
				child.stdout.on("data", (chunk) => (out += chunk));
				child.stderr.on("data", (chunk) => (out += chunk));
				child.on("close", () => resolve(out));
			});
			const rows = listed.split("\n").filter((line) => line.startsWith("blablador "));
			const row = (id) => rows.find((line) => line.split(/\s+/)[1] === id) ?? "";
			// Look the column up by header, not by position: every row contains both "yes" and "no" (the
			// images column), so searching a whole row stays green even when the thinking value is wrong,
			// and pi's 1.x output may move the columns around under us.
			const thinkingCol = listed.split("\n", 1)[0].split(/\s+/).indexOf("thinking");
			const thinking = (id) => row(id).split(/\s+/)[thinkingCol] ?? "";
			// JSC adds and drops aliases without notice, so a count would go red the day the catalog grows
			// while the extension is fine: assert the ids that must always be there, and read the effort
			// wiring off the thinking column (every family is thinking-capable since the 2026-12-22
			// unification, so pi reports yes for all of them).
			const required = ["alias-code", "alias-fast", "alias-eve", "alias-huge"];
			const missing = required.filter((id) => !row(id));
			check("catalog ids", missing.length === 0, `rows=${rows.length} missing=${missing.join(",")}`);
			check(
				"thinking column",
				thinkingCol > 0 &&
					thinking("alias-code") === "yes" &&
					thinking("alias-fast") === "yes" &&
					thinking("alias-eve") === "yes",
				`col=${thinkingCol} code=${thinking("alias-code")} fast=${thinking("alias-fast")} eve=${thinking("alias-eve")}`,
			);
		},
	},
};

if (process.argv.includes("--list")) {
	for (const [name, test] of Object.entries(tests)) console.log(`${name.padEnd(10)} ${test.note}`);
	console.log("\nNo argument runs every group. Partial names match by prefix.");
	process.exit(0);
}

const wanted = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const names = wanted.length
	? Object.keys(tests).filter((name) => wanted.some((want) => name.startsWith(want)))
	: Object.keys(tests);
if (!names.length) {
	console.error(`no group matches ${wanted.join(", ")}; try --list`);
	process.exit(2);
}

for (const name of names) {
	console.log(`\n# ${name}`);
	await tests[name].run();
}

// Not covered, on purpose: malformed or partial streams need a mock server and live in pi-ai's own
// stream code, which this extension does not touch; cross-provider handoff needs a second provider.
const seconds = Math.round((performance.now() - started) / 1000);
console.log(failed ? `\n${failed} check(s) failed in ${seconds}s` : `\nall checks passed in ${seconds}s`);
process.exit(failed ? 1 : 0);

// A 64x64 solid red PNG, so image support is tested without shipping a fixture.
function png64x64Red() {
	const chunk = (type, data) => {
		const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
		const header = Buffer.alloc(4);
		header.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(zlib.crc32(body) >>> 0);
		return Buffer.concat([header, body, crc]);
	};
	const pixel = Buffer.from([0xff, 0, 0, 0xff]);
	const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: 64 }, () => pixel)]);
	const header = Buffer.alloc(13);
	header.writeUInt32BE(64, 0);
	header.writeUInt32BE(64, 4);
	header[8] = 8; // bit depth
	header[9] = 6; // RGBA
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", zlib.deflateSync(Buffer.concat(Array.from({ length: 64 }, () => row)))),
		chunk("IEND", Buffer.alloc(0)),
	]);
}
