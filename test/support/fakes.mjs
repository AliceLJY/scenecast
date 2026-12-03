// Stand-ins for the two external programs scenecast drives — Playwright's
// Chromium and the ffmpeg binary — so the capture/encode pipeline can be
// tested without a browser download, without ffmpeg, and without network.
//
// Fake Playwright: a throwaway package directory (package.json + index.js)
// pointed to by SCENECAST_PLAYWRIGHT, which is the first place
// src/playwright-loader.mjs looks. Its `chromium.launch` forwards to whatever
// the current test installed with setFakeChromium(). Pages run the REAL
// src/engine.mjs against test/support/fake-dom.mjs, and a "screenshot" is a
// serialised snapshot of the scene element's state — so identical visual
// states give byte-identical frames, as real PNGs would.
//
// Fake ffmpeg: an executable named `ffmpeg` in a temp dir prepended to PATH.
// It logs its argv (and which frame files existed at call time) and writes a
// placeholder output file, or exits 1 when FAKE_FFMPEG_FAIL=1.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createFakeGlobals, withFakeGlobals, snapshot } from "./fake-dom.mjs";

const HOOK = "__scenecastFakeChromium";

export async function installFakePlaywrightModule() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-fake-playwright-"));
  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "playwright", version: "0.0.0-fake", main: "index.js" }));
  await fs.writeFile(
    path.join(dir, "index.js"),
    `module.exports = { chromium: { launch: (opts) => globalThis.${HOOK}.launch(opts) } };\n`,
  );
  process.env.SCENECAST_PLAYWRIGHT = dir;
  return dir;
}

export function setFakeChromium(chromium) {
  globalThis[HOOK] = chromium;
  return chromium;
}

// body: () => FakeElement   — a fresh <body> per page (the engine mutates it)
// launch: async (opts) => void — throw to simulate a launch failure
// screenshot: (sceneEl, index) => Buffer — override the default snapshot
export function createFakeChromium({ body, launch, screenshot } = {}) {
  const log = { launches: [], contextOptions: [], gotos: [], renders: [], screenshots: [], closed: [] };

  function makePage(root) {
    const globals = createFakeGlobals(root);
    return {
      async goto(url, opts) {
        log.gotos.push({ url, opts });
      },
      async emulateMedia() {},
      async evaluate(fn, arg) {
        if (Array.isArray(arg)) log.renders.push([...arg]);
        return withFakeGlobals(globals, () => fn(arg));
      },
      locator(sel) {
        return {
          nth(i) {
            const el = () => root.querySelectorAll(sel)[i];
            return {
              async waitFor() {
                if (!el()) throw new Error(`fake locator: nothing matches ${sel} #${i}`);
              },
              async scrollIntoViewIfNeeded() {},
              async evaluate(fn) {
                return fn(el());
              },
              async screenshot(opts) {
                log.screenshots.push(opts);
                return screenshot ? screenshot(el(), log.screenshots.length) : Buffer.from(snapshot(el()));
              },
            };
          },
        };
      },
    };
  }

  return {
    log,
    async launch(opts) {
      log.launches.push(opts);
      if (launch) await launch(opts);
      return {
        async newContext(opts2) {
          log.contextOptions.push(opts2);
          return {
            async newPage() {
              return makePage(body());
            },
            async close() {
              log.closed.push("context");
            },
          };
        },
        async close() {
          log.closed.push("browser");
        },
      };
    },
  };
}

export async function installFakeFfmpeg() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-fake-ffmpeg-"));
  const logFile = path.join(dir, "calls.jsonl");
  const script = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
const i = args.indexOf("-i");
let frames = null;
if (i >= 0 && args[i + 1].endsWith("%05d.png")) {
  try { frames = fs.readdirSync(path.dirname(args[i + 1])).sort(); } catch { frames = "missing"; }
}
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ args, frames }) + "\\n");
if (process.env.FAKE_FFMPEG_FAIL === "1") process.exit(1);
fs.writeFileSync(args[args.length - 1], "fake video");
`;
  const bin = path.join(dir, "ffmpeg");
  await fs.writeFile(bin, script, { mode: 0o755 });
  return {
    dir,
    async calls() {
      try {
        const text = await fs.readFile(logFile, "utf8");
        return text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
      } catch (e) {
        if (e.code === "ENOENT") return [];
        throw e;
      }
    },
    async reset() {
      await fs.rm(logFile, { force: true });
    },
  };
}
