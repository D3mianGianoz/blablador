// Live smoke through the real OpenCode binary, the one thing the unit harness cannot prove: that
// OpenCode actually loads dist/, and that the catalog it publishes is the LIVE gateway answer, not
// the bundled fallback. Runs isolated (temp HOME/XDG, inline config, project config off) so stored
// connections and global settings cannot mask a broken plugin. Needs BLABLADOR_API_TOKEN; skips
// without it or without the opencode binary, so CI without a secret stays green.
//
//   npm run test:live
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchLiveModels, TOKEN_ENV } from "blablador-core";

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
try {
  const listed = spawnSync(
    bin,
    ["models", "--standalone", "--print-logs"],
    {
      cwd: repo,
      encoding: "utf8",
      timeout: 180_000,
      env: {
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
      },
    },
  );
  const output = `${listed.stdout ?? ""}\n${listed.stderr ?? ""}`;

  check("opencode models exits clean", listed.status === 0, `status=${listed.status}`);

  // A fallback to the bundled catalog is only visible in --print-logs; if it fired, live discovery
  // broke somewhere inside the plugin while the gateway itself was fine.
  check("no fallback warning", !/keeping the .* catalog/.test(output), output.match(/blablador: keeping[^\\n]*/)?.[0] ?? "");

  // The plugin must be loaded at all: with a credential present, activation makes its models appear.
  const ids = new Set(
    (listed.stdout ?? "")
      .split("\n")
      .map((line) => /^blablador\/(\S+)/.exec(line)?.[1])
      .filter(Boolean),
  );
  check("plugin published models", ids.size >= 5, `ids=${ids.size}`);

  const expectedIDs = expected.map((model) => model.id).sort();
  const listedIDs = [...ids].sort();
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

  // A token echoed into logs cannot be unsent; assert it never reaches stdout/stderr.
  check("token not leaked in output", !output.includes(token));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exit(failed ? 1 : 0);
