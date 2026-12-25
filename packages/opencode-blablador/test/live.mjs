// Live smoke through the real OpenCode binary, the one thing the unit harness cannot prove: that
// OpenCode actually loads dist/, and that the catalog it publishes is the LIVE gateway answer, not
// the bundled fallback. Runs isolated (temp HOME/XDG, inline config, project config off) so stored
// connections and global settings cannot mask a broken plugin. Needs BLABLADOR_API_TOKEN; skips
// without it or without the opencode binary, so CI without a secret stays green.
//
// Covers the catalog, one real completion (the effort word end-to-end) and image input; pi's
// overflow, abort, tools and unicode groups stay uncovered here.
//
//   npm run test:live
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { fetchLiveModels, NOT_CHAT, TOKEN_ENV } from "blablador-core";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const token = (process.env[TOKEN_ENV] ?? "").trim();

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) failed++;
}

const which = spawnSync("which", ["opencode"], { encoding: "utf8" });
const bin = which.stdout?.trim();
if (!bin) {
  console.log("SKIP  no opencode binary on PATH");
  process.exit(0);
}
if (!token) {
  console.log(`SKIP  ${TOKEN_ENV} is not set; the live smoke needs a real token`);
  process.exit(0);
}

// Reference answer straight from the gateway: whatever opencode ends up publishing must match it.
const expected = await fetchLiveModels(token, AbortSignal.timeout(30_000));

const tmp = mkdtempSync(join(tmpdir(), "blablador-live-"));
// Isolated env shared by every run: a temp HOME/XDG plus the inline plugin config, so stored
// connections and global settings cannot mask a broken plugin.
const env = {
  ...process.env,
  HOME: tmp,
  XDG_CONFIG_HOME: join(tmp, ".config"),
  XDG_DATA_HOME: join(tmp, ".local", "share"),
  XDG_CACHE_HOME: join(tmp, ".cache"),
  // Absolute path: relative plugin paths in inline config resolve against the (temp) config
  // dir, not cwd. OpenCode also requires a plugin entry to be a directory, hence dist/.
  OPENCODE_CONFIG_CONTENT: JSON.stringify({ plugins: [join(repo, "dist")] }),
  OPENCODE_CONFIG_PROJECT_DISABLE: "1",
  OPENCODE_DISABLE_CLAUDE_CODE: "1",
  [TOKEN_ENV]: token,
};
const run = (args) => spawnSync(bin, args, { cwd: repo, encoding: "utf8", timeout: 180_000, env });

try {
  const listed = run(["models", "--standalone", "--print-logs"]);
  const output = `${listed.stdout ?? ""}\n${listed.stderr ?? ""}`;

  check("opencode models exits clean", listed.status === 0, `status=${listed.status}`);

  // A fallback to the bundled catalog is only visible in --print-logs; if it fired, live discovery
  // broke somewhere inside the plugin while the gateway itself was fine.
  check("no fallback warning", !/keeping the .* catalog/.test(output), output.match(/blablador: keeping[^\n]*/)?.[0] ?? "");

  // The plugin must be loaded at all: with a credential present, activation makes its models appear.
  // The whole line after the prefix: model ids may contain spaces in principle (descriptive ids
  // could, until the 2026-12-14 prune), and `opencode models` prints exactly `blablador/<id>`,
  // nothing after it. [^\r\n] keeps a trailing CR out of the capture, which a bare . would keep.
  const ids = new Set(
    (listed.stdout ?? "")
      .split("\n")
      .map((line) => /^blablador\/([^\r\n]+)/.exec(line)?.[1])
      .filter(Boolean),
  );
  check("plugin published models", ids.size >= 5, `ids=${ids.size}`);

  const expectedIDs = expected.map((model) => model.id).sort();
  // The gateway answer is chat-only (NOT_CHAT), while what the CLI prints is a host choice:
  // v2.6.7 leaves image-type models out of `models`, a pinned or newer host may list them.
  // Filtering the printed list to chat ids keeps the strict comparison stable either way.
  const listedIDs = [...ids].filter((id) => !NOT_CHAT.test(id)).sort();
  const same = expectedIDs.length === listedIDs.length && expectedIDs.every((id, i) => id === listedIDs[i]);
  check(
    "published catalog matches the live gateway answer",
    same,
    same ? `count=${listedIDs.length}` : `live=${expectedIDs.length} listed=${listedIDs.length}`,
  );
  if (!same) {
    const missing = expectedIDs.filter((id) => !ids.has(id));
    const extra = listedIDs.filter((id) => !expectedIDs.includes(id));
    if (missing.length) console.log(`      missing from opencode: ${missing.join(",")}`);
    if (extra.length) console.log(`      extra in opencode: ${extra.join(",")}`);
  }

  // One real completion, with the effort variant spelled out: `#high` is accepted end-to-end only
  // if the qwen map sends the word the gateway takes (a wrong family 400s, so status + answer prove it).
  const completed = run(["run", "--standalone", "--print-logs", "-m", "blablador/alias-code#high", "Reply with exactly: OK"]);
  const completedOut = `${completed.stdout ?? ""}\n${completed.stderr ?? ""}`;
  check("completion exits clean", completed.status === 0, `status=${completed.status}`);
  // stdout only: --print-logs puts server logs on stderr, where a line like "200 OK" would
  // satisfy the regex with no answer ever arriving. The detail still shows both streams.
  check("effort variant accepted end-to-end", /OK/.test(completed.stdout ?? ""), JSON.stringify(completedOut.slice(0, 80)));

  // Image input through -f, no fixture: a 64x64 solid red PNG built on the fly (pi does the same).
  const png = join(tmp, "red.png");
  writeFileSync(png, png64x64Red());
  const vision = run([
    "run",
    "--standalone",
    "--print-logs",
    "-m",
    "blablador/alias-code",
    "-f",
    png,
    "What is the dominant colour of this image? One word.",
  ]);
  const visionOut = `${vision.stdout ?? ""}\n${vision.stderr ?? ""}`;
  check("image run exits clean", vision.status === 0, `status=${vision.status}`);
  // stdout only: stderr log text like "redirect" must not read as a red detection.
  check("image input (red detected)", /red/i.test(vision.stdout ?? ""), JSON.stringify(visionOut.slice(0, 80)));

  // A token echoed into logs cannot be unsent; assert it reaches neither stream of any run.
  check("token not leaked in output", ![output, completedOut, visionOut].some((s) => s.includes(token)));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);

// A 64x64 solid red PNG, so image support is tested without shipping a fixture. (Same builder as
// pi's behaviour.mjs; kept local so this suite has no cross-package import.)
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
