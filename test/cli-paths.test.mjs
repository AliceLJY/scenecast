// CLI boundary cases not covered by cli.test.mjs: "~" expansion for every
// path option, and flags whose value handling differs. Every case stops before
// a browser is needed (missing input/voiceover file, or a parse error), so no
// Playwright browser or ffmpeg is required. HOME points at a temp dir.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const execFileP = promisify(execFile);
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.mjs");

let home;
let cwd;

before(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-home-"));
  cwd = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-cwd-"));
});

after(async () => {
  await fs.rm(home, { recursive: true, force: true });
  await fs.rm(cwd, { recursive: true, force: true });
});

async function run(args) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  try {
    const { stdout, stderr } = await execFileP("node", [CLI, ...args], { env, cwd });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

test("~/ in the input path is expanded to the home directory", async () => {
  const r = await run(["render", "~/missing-deck.html", "-o", "out.mp4"]);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.includes(path.join(home, "missing-deck.html")), r.stderr);
});

test("~/ in --voiceover is expanded too", async () => {
  await fs.writeFile(path.join(home, "deck.html"), "<p>x</p>");
  const r = await run(["render", "~/deck.html", "-o", "~/out.mp4", "--voiceover", "~/missing-vo.wav"]);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.includes(path.join(home, "missing-vo.wav")), r.stderr);
});

test("~user/... is not treated as the current user's home; it stays a relative path", async () => {
  const r = await run(["render", "~someone/deck.html", "-o", "out.mp4"]);
  assert.equal(r.code, 1);
  assert.ok(r.stderr.includes(path.join(cwd, "~someone", "deck.html")), r.stderr);
});

test("--keep-frames is a boolean flag and does not swallow the next argument", async () => {
  const r = await run(["render", "--keep-frames", "nothing-here.html", "-o", "out.mp4"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ENOENT/);
  assert.ok(r.stderr.includes("nothing-here.html"), r.stderr);
});

test("-o followed by another flag reports the missing value instead of writing to a file called --fps", async () => {
  const r = await run(["render", "deck.html", "-o", "--fps", "30"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /option -o needs a value/);
});

test("--help anywhere after render prints usage and exits 0", async () => {
  const r = await run(["render", "deck.html", "-o", "out.mp4", "--help"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Usage:/);
});

test("an unsupported output extension is rejected before the input is even read", async () => {
  const r = await run(["render", "missing.html", "-o", "out.mov"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unsupported output extension "\.mov"/);
});
