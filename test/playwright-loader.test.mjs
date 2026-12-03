// Which Playwright install scenecast picks (src/playwright-loader.mjs). Uses
// throwaway package dirs in a temp folder; nothing is launched.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadPlaywright } from "../src/playwright-loader.mjs";

let tmp;
const saved = { a: process.env.SCENECAST_PLAYWRIGHT, b: process.env.PLAYWRIGHT_MODULE_PATH };

async function fakePackage(name, body) {
  const dir = path.join(tmp, name);
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "playwright", main: "index.js" }));
  await fs.writeFile(path.join(dir, "index.js"), body);
  return dir;
}

before(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "scenecast-loader-"));
});

afterEach(() => {
  for (const [k, v] of [["SCENECAST_PLAYWRIGHT", saved.a], ["PLAYWRIGHT_MODULE_PATH", saved.b]]) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

after(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

test("SCENECAST_PLAYWRIGHT wins over PLAYWRIGHT_MODULE_PATH and the local install", async () => {
  const first = await fakePackage("first", "module.exports = { chromium: { tag: 'first' } };");
  const second = await fakePackage("second", "module.exports = { chromium: { tag: 'second' } };");
  process.env.SCENECAST_PLAYWRIGHT = first;
  process.env.PLAYWRIGHT_MODULE_PATH = second;
  const { module, source } = loadPlaywright();
  assert.equal(source, first);
  assert.equal(module.chromium.tag, "first");
});

test("an override without a chromium export is skipped in favour of the next candidate", async () => {
  const broken = await fakePackage("broken", "module.exports = { firefox: {} };");
  const good = await fakePackage("good", "module.exports = { chromium: { tag: 'good' } };");
  process.env.SCENECAST_PLAYWRIGHT = broken;
  process.env.PLAYWRIGHT_MODULE_PATH = good;
  assert.equal(loadPlaywright().source, good);
});

test("an override that throws on require, or does not exist, is skipped", async () => {
  const throws = await fakePackage("throws", "throw new Error('boom');");
  const good = await fakePackage("good2", "module.exports = { chromium: { tag: 'good2' } };");
  process.env.SCENECAST_PLAYWRIGHT = throws;
  process.env.PLAYWRIGHT_MODULE_PATH = good;
  assert.equal(loadPlaywright().source, good);
  process.env.SCENECAST_PLAYWRIGHT = path.join(tmp, "does-not-exist");
  assert.equal(loadPlaywright().source, good);
});
