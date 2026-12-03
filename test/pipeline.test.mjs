// Capture + encode pipeline (src/renderer.mjs, src/index.mjs) with Playwright
// and ffmpeg replaced by the fakes in test/support/fakes.mjs. No browser, no
// ffmpeg, no network; all files live in fresh temp directories.
//
// What is covered: the frame schedule (how many frames per scene and which
// virtual times are rendered), scene-duration overrides, the dead-frame
// warning, the bundled→system-Chrome launch fallback, browser cleanup on
// failure, work-directory naming and cleanup, voiceover handling, and the
// error paths before / during / after capture.
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { captureFrames } from "../src/renderer.mjs";
import { renderHtmlToVideo } from "../src/index.mjs";
import { h } from "./support/fake-dom.mjs";
import { installFakePlaywrightModule, setFakeChromium, createFakeChromium, installFakeFfmpeg } from "./support/fakes.mjs";

let fakePwDir;
let ffmpeg;
let tmp;
const savedPath = process.env.PATH;
const savedPw = process.env.SCENECAST_PLAYWRIGHT;

before(async () => {
  fakePwDir = await installFakePlaywrightModule();
  ffmpeg = await installFakeFfmpeg();
  process.env.PATH = `${ffmpeg.dir}${path.delimiter}${savedPath}`;
});

after(async () => {
  process.env.PATH = savedPath;
  if (savedPw === undefined) delete process.env.SCENECAST_PLAYWRIGHT;
  else process.env.SCENECAST_PLAYWRIGHT = savedPw;
  await fs.rm(fakePwDir, { recursive: true, force: true });
  await fs.rm(ffmpeg.dir, { recursive: true, force: true });
});

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-pipeline-"));
  delete process.env.FAKE_FFMPEG_FAIL;
  await ffmpeg.reset();
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

// A body factory: a fresh DOM per page, because the engine mutates it.
const deck = (...scenes) => () => h("body", {}, ...scenes.map((s) => s()));
const animatedScene = (attrs = {}) => () =>
  h("section", { "data-scene": "", ...attrs }, h("h1", { "data-anim": "fade-up", "data-anim-ease": "linear", "data-anim-duration": "10" }, "Hi"));
const staticScene = (attrs = {}) => () => h("section", { "data-scene": "", ...attrs }, h("p", {}, "still"));

async function writeInput(name = "deck.html") {
  const input = path.join(tmp, name);
  await fs.writeFile(input, "<!doctype html><title>placeholder — the fake browser never parses it</title>");
  return input;
}

const captureDefaults = { sceneSelector: "[data-scene]", sceneDuration: 1, fps: 4, deckWidth: 400, deckHeight: 225, scale: 2, channel: "" };

async function capture(chromium, opts = {}) {
  setFakeChromium(chromium);
  const input = await writeInput();
  const framesDir = path.join(tmp, "frames");
  await fs.mkdir(framesDir, { recursive: true });
  const r = await captureFrames({ ...captureDefaults, input, framesDir, ...opts });
  return { r, framesDir, input };
}

// ------------------------------------------------------------ frame schedule

test("frames per scene = round(fps × duration); the last frame lands exactly on the scene end", async () => {
  const chromium = createFakeChromium({ body: deck(animatedScene({ "data-scene-duration": "1" }), animatedScene()) });
  const { r, framesDir } = await capture(chromium, { fps: 4, sceneDuration: 0.5 });
  assert.equal(r.scenes, 2);
  assert.equal(r.frames, 6);
  assert.deepEqual(chromium.log.renders, [
    [0, 0], [0, 0.25], [0, 0.5], [0, 1], // scene 1: declared 1s → 4 frames, last at t=1
    [1, 0], [1, 0.5], //                    scene 2: default 0.5s → 2 frames
  ]);
  assert.deepEqual(await fs.readdir(framesDir), ["00001.png", "00002.png", "00003.png", "00004.png", "00005.png", "00006.png"]);
  assert.equal(r.playwright, fakePwDir, "reports which Playwright install was used");
});

test("data-scene-duration: positive numbers win (\"1.5s\" reads as 1.5); 0, negative and junk fall back to the default", async () => {
  const chromium = createFakeChromium({
    body: deck(
      staticScene({ "data-scene-duration": "0" }),
      staticScene({ "data-scene-duration": "-2" }),
      staticScene({ "data-scene-duration": "abc" }),
      staticScene({ "data-scene-duration": "1.5s" }),
    ),
  });
  const { r } = await capture(chromium, { fps: 2, sceneDuration: 1 });
  const perScene = [0, 1, 2, 3].map((i) => chromium.log.renders.filter(([s]) => s === i).length);
  assert.deepEqual(perScene, [2, 2, 2, 3]);
  assert.equal(r.frames, 9);
});

test("a scene shorter than one frame still yields one frame, rendered at its end time", async () => {
  const chromium = createFakeChromium({ body: deck(staticScene({ "data-scene-duration": "0.1" })) });
  const { r } = await capture(chromium, { fps: 2 });
  assert.equal(r.frames, 1);
  assert.deepEqual(chromium.log.renders, [[0, 0.1]]);
});

test("frame files hold the screenshot bytes in capture order", async () => {
  let n = 0;
  const chromium = createFakeChromium({ body: deck(staticScene()), screenshot: () => Buffer.from(`frame-${++n}`) });
  const { framesDir } = await capture(chromium, { fps: 3, sceneDuration: 1 });
  const contents = await Promise.all(["00001.png", "00002.png", "00003.png"].map((f) => fs.readFile(path.join(framesDir, f), "utf8")));
  assert.deepEqual(contents, ["frame-1", "frame-2", "frame-3"]);
});

// ------------------------------------------------------- dead-frame warning

test("dead-frame warning fires only for a scene that declares animation but never changes", async () => {
  const typo = () => h("section", { "data-scene": "" }, h("h1", { "data-anim": "fade-in" }, "typo"));
  const chromium = createFakeChromium({ body: deck(animatedScene(), staticScene(), typo) });
  const { r } = await capture(chromium, { fps: 4, sceneDuration: 1 });
  const dead = r.warnings.filter((w) => /frames are identical/.test(w));
  assert.deepEqual(dead, ["scene 3 declares animation but all 4 frames are identical — the animation may not be running"]);
  assert.ok(r.warnings.includes('unknown data-anim="fade-in"'), "engine warnings are passed through");
});

test("dead-frame warning is skipped for single-frame scenes", async () => {
  const typo = () => h("section", { "data-scene": "", "data-scene-duration": "0.1" }, h("h1", { "data-anim": "fade-in" }, "x"));
  const chromium = createFakeChromium({ body: deck(typo) });
  const { r } = await capture(chromium, { fps: 2 });
  assert.equal(r.warnings.filter((w) => /frames are identical/.test(w)).length, 0);
});

// ------------------------------------------------------ browser / page setup

test("context, navigation and screenshots use the documented settings; input paths with # and spaces become a proper file URL", async () => {
  const chromium = createFakeChromium({ body: deck(staticScene()) });
  setFakeChromium(chromium);
  const input = await writeInput("my deck #1 草稿.html");
  const framesDir = path.join(tmp, "frames");
  await fs.mkdir(framesDir);
  await captureFrames({ ...captureDefaults, input, framesDir, deckWidth: 1200, deckHeight: 675, scale: 3 });
  assert.deepEqual(chromium.log.contextOptions, [{ viewport: { width: 1200, height: 675 }, deviceScaleFactor: 3, reducedMotion: "reduce" }]);
  assert.equal(chromium.log.gotos.length, 1);
  assert.equal(chromium.log.gotos[0].url, pathToFileURL(input).href);
  assert.match(chromium.log.gotos[0].url, /%231/, "# must be escaped, or everything after it is lost as a URL fragment");
  assert.deepEqual(chromium.log.gotos[0].opts, { waitUntil: "load" });
  assert.ok(chromium.log.screenshots.every((o) => o.animations === "disabled" && o.type === "png"));
  assert.deepEqual(chromium.log.closed, ["context", "browser"]);
});

test("no channel: bundled Chromium first, then system Chrome", async () => {
  const chromium = createFakeChromium({
    body: deck(staticScene()),
    launch: async (o) => {
      if (!o.channel) throw new Error("bundled browser missing");
    },
  });
  const { r } = await capture(chromium);
  assert.deepEqual(chromium.log.launches, [{ headless: true }, { headless: true, channel: "chrome" }]);
  assert.equal(r.scenes, 1);
});

test("when both launches fail, the bundled-browser error (with its install hint) is the one reported", async () => {
  const chromium = createFakeChromium({
    body: deck(staticScene()),
    launch: async (o) => {
      throw new Error(o.channel ? "chrome not installed" : "run npx playwright install");
    },
  });
  await assert.rejects(capture(chromium), /run npx playwright install/);
  assert.equal(chromium.log.launches.length, 2);
});

test("an explicit channel is used as-is, with no fallback", async () => {
  const chromium = createFakeChromium({
    body: deck(staticScene()),
    launch: async () => {
      throw new Error("msedge missing");
    },
  });
  await assert.rejects(capture(chromium, { channel: "msedge" }), /msedge missing/);
  assert.deepEqual(chromium.log.launches, [{ headless: true, channel: "msedge" }]);
});

test("no matching scenes: a clear error, and the browser is still closed", async () => {
  const chromium = createFakeChromium({ body: deck(() => h("div", {}, "no scenes here")) });
  await assert.rejects(capture(chromium), /No scenes matched selector: \[data-scene\]/);
  assert.deepEqual(chromium.log.closed, ["context", "browser"]);
});

test("a failure mid-capture still closes the context and the browser", async () => {
  const chromium = createFakeChromium({
    body: deck(staticScene()),
    screenshot: () => {
      throw new Error("screenshot exploded");
    },
  });
  await assert.rejects(capture(chromium), /screenshot exploded/);
  assert.deepEqual(chromium.log.closed, ["context", "browser"]);
});

// ------------------------------------------------------- renderHtmlToVideo

const renderDefaults = { deckWidth: 400, deckHeight: 225, width: 640, height: 360, fps: 4, sceneDuration: 1 };

test("renderHtmlToVideo: encodes from a per-render work dir next to the output, then removes it", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene(), animatedScene()) }));
  const input = await writeInput();
  const output = path.join(tmp, "nested", "dir", "out.mp4"); // parent does not exist yet
  const r = await renderHtmlToVideo({ ...renderDefaults, input, output });

  assert.equal(r.output, output);
  assert.equal(r.scenes, 2);
  assert.equal(r.frames, 8);
  assert.equal(r.durationSeconds, 2);
  assert.equal(r.voiceoverOutput, null);
  assert.deepEqual(r.warnings, []);
  assert.equal(await fs.readFile(output, "utf8"), "fake video");

  const calls = await ffmpeg.calls();
  assert.equal(calls.length, 1);
  const { args, frames } = calls[0];
  const pattern = args[args.indexOf("-i") + 1];
  assert.match(path.basename(path.dirname(path.dirname(pattern))), new RegExp(`^\\.scenecast-out-${process.pid}-\\d+$`));
  assert.equal(path.dirname(path.dirname(path.dirname(pattern))), path.dirname(output), "work dir sits beside the output");
  assert.equal(frames.length, 8, "all frames exist when ffmpeg runs");
  assert.equal(args[args.indexOf("-framerate") + 1], "4");
  assert.ok(args.includes("scale=640:360:flags=lanczos"));

  const leftovers = (await fs.readdir(path.dirname(output))).filter((n) => n.startsWith(".scenecast-"));
  assert.deepEqual(leftovers, []);
});

test("renderHtmlToVideo: keepFrames leaves the work dir and its frames in place", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const output = path.join(tmp, "out.webm");
  await renderHtmlToVideo({ ...renderDefaults, input, output, keepFrames: true });
  const work = (await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-out-"));
  assert.equal(work.length, 1);
  assert.equal((await fs.readdir(path.join(tmp, work[0], "frames"))).length, 4);
});

test("renderHtmlToVideo: a caller workDir keeps its other files; only workDir/frames is removed", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const workDir = path.join(tmp, "caller-work");
  await fs.mkdir(workDir);
  await fs.writeFile(path.join(workDir, "notes.txt"), "keep me");
  await renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4"), workDir });
  assert.equal(await fs.readFile(path.join(workDir, "notes.txt"), "utf8"), "keep me");
  await assert.rejects(fs.access(path.join(workDir, "frames")), { code: "ENOENT" });
});

test("SUSPECTED BUG: a caller workDir that already has a frames/ folder loses its contents without warning", { todo: "index.mjs:50 and :95 rm -rf workDir/frames before and after the render; maybe intended, but a library caller who points workDir at an existing folder loses files" }, async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const workDir = path.join(tmp, "caller-work");
  await fs.mkdir(path.join(workDir, "frames"), { recursive: true });
  await fs.writeFile(path.join(workDir, "frames", "my-own-file.png"), "precious");
  try {
    await renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4"), workDir });
  } catch {
    // refusing to run would also be acceptable; what matters is the file below
  }
  assert.equal(await fs.readFile(path.join(workDir, "frames", "my-own-file.png"), "utf8"), "precious");
});

test("renderHtmlToVideo: concurrent renders to the same output use separate work dirs", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const output = path.join(tmp, "same.mp4");
  await Promise.all([renderHtmlToVideo({ ...renderDefaults, input, output }), renderHtmlToVideo({ ...renderDefaults, input, output })]);
  const calls = await ffmpeg.calls();
  assert.equal(calls.length, 2);
  const dirs = calls.map(({ args }) => path.dirname(args[args.indexOf("-i") + 1]));
  assert.notEqual(dirs[0], dirs[1]);
  for (const c of calls) assert.equal(c.frames.length, 4, "neither render wiped the other's frames");
  assert.deepEqual((await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-")), []);
});

test("renderHtmlToVideo: voiceover on .mp4 muxes into *-voiceover.mp4 (extension case-insensitive)", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const voiceover = path.join(tmp, "vo.m4a");
  await fs.writeFile(voiceover, "audio");
  const output = path.join(tmp, "Talk.MP4");
  const r = await renderHtmlToVideo({ ...renderDefaults, input, output, voiceover });
  assert.equal(r.voiceoverOutput, path.join(tmp, "Talk-voiceover.mp4"));
  const calls = await ffmpeg.calls();
  assert.equal(calls.length, 2);
  const mux = calls[1].args;
  assert.deepEqual(mux.filter((a, i) => mux[i - 1] === "-i"), [output, voiceover]);
  assert.equal(mux.at(-1), r.voiceoverOutput);
  assert.ok(mux.join(" ").includes("-c:v copy"), "video stream is copied, not re-encoded");
});

test("renderHtmlToVideo: voiceover with .webm/.gif is skipped with a warning", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const voiceover = path.join(tmp, "vo.m4a");
  await fs.writeFile(voiceover, "audio");
  const r = await renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.gif"), voiceover });
  assert.equal(r.voiceoverOutput, null);
  assert.deepEqual(r.warnings, ["voiceover is only supported for .mp4 output; skipped (.gif)"]);
  assert.equal((await ffmpeg.calls()).length, 1, "no mux call");
});

test("renderHtmlToVideo: a missing input or voiceover fails before any browser launch or work dir", async () => {
  const chromium = setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  await assert.rejects(renderHtmlToVideo({ ...renderDefaults, input: path.join(tmp, "nope.html"), output: path.join(tmp, "a.mp4") }), { code: "ENOENT" });
  await assert.rejects(renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "b.mp4"), voiceover: path.join(tmp, "nope.wav") }), { code: "ENOENT" });
  assert.equal(chromium.log.launches.length, 0);
  assert.deepEqual((await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-")), []);
});

test("renderHtmlToVideo: capture failure removes the work dir", async () => {
  setFakeChromium(createFakeChromium({ body: deck(() => h("div", {}, "no scenes")) }));
  const input = await writeInput();
  await assert.rejects(renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4") }), /No scenes matched/);
  assert.deepEqual((await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-")), []);
});

test("renderHtmlToVideo: ffmpeg missing from PATH gives install instructions and cleans up", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-empty-path-"));
  const pathBefore = process.env.PATH;
  process.env.PATH = empty;
  try {
    await assert.rejects(renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4") }), /ffmpeg was not found on PATH[\s\S]*brew install ffmpeg/);
  } finally {
    process.env.PATH = pathBefore;
    await fs.rm(empty, { recursive: true, force: true });
  }
  assert.deepEqual((await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-")), []);
});

test("renderHtmlToVideo: an ffmpeg failure rejects and cleans up", async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  process.env.FAKE_FFMPEG_FAIL = "1";
  await assert.rejects(renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4") }));
  assert.deepEqual((await fs.readdir(tmp)).filter((n) => n.startsWith(".scenecast-")), []);
});

test("SUSPECTED BUG: an option passed as undefined replaces the default instead of using it", { todo: "index.mjs:28 spreads options over DEFAULTS, so { fps: undefined } (common when forwarding optional settings) throws \"fps must be finite and > 0 (got undefined)\"" }, async () => {
  setFakeChromium(createFakeChromium({ body: deck(animatedScene()) }));
  const input = await writeInput();
  const r = await renderHtmlToVideo({ ...renderDefaults, input, output: path.join(tmp, "out.mp4"), fps: undefined, sceneSelector: undefined });
  assert.equal(r.frames, 30); // default 30 fps × 1 s
});
