// Animation engine (src/engine.mjs). It normally runs inside Chromium via
// page.evaluate(); here it runs under Node against test/support/fake-dom.mjs,
// so these tests need no browser. They cover how the engine reads the deck's
// data-* attributes (the only "input" a deck author gives it) and what each
// element looks like at a given virtual time.
//
// Tests marked { todo } pin suspected bugs: they assert the behaviour the
// README / code comments promise, currently fail, and are reported as TODO
// (not as failures) by node --test. See the PR description for details.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installSceneEngine } from "../src/engine.mjs";
import { h, computed, installFakeDom } from "./support/fake-dom.mjs";

function run(scenes, fn) {
  const body = h("body", {}, ...scenes);
  const uninstall = installFakeDom(body);
  try {
    const info = installSceneEngine("[data-scene]");
    return fn({ info, sc: globalThis.window.__scenecast });
  } finally {
    uninstall();
  }
}

const scene = (...children) => h("section", { "data-scene": "" }, ...children);
const near = (actual, expected, msg) => assert.ok(Math.abs(Number(actual) - expected) < 1e-9, `${msg ?? ""} expected ${expected}, got ${actual}`);

// ---------------------------------------------------------------- presets

test("fade-up starts hidden and 28px low, ends visible and in place", () => {
  const el = h("h1", { "data-anim": "fade-up" }, "Hi");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    assert.equal(el.style.opacity, "0");
    assert.equal(el.style.transform, "translate(0px, 28px)");
    sc.render(0, 0.6); // default duration
    assert.equal(el.style.opacity, "1");
    assert.equal(el.style.transform, "translate(0px, 0px)");
  });
});

test("each slide preset moves from the documented side", () => {
  const els = {
    "fade-down": h("p", { "data-anim": "fade-down" }),
    "fade-left": h("p", { "data-anim": "fade-left" }),
    "fade-right": h("p", { "data-anim": "fade-right" }),
    "zoom-in": h("p", { "data-anim": "zoom-in" }),
  };
  run([scene(...Object.values(els))], ({ sc }) => {
    sc.init(0);
    assert.equal(els["fade-down"].style.transform, "translate(0px, -28px)");
    assert.equal(els["fade-left"].style.transform, "translate(-56px, 0px)");
    assert.equal(els["fade-right"].style.transform, "translate(56px, 0px)");
    assert.equal(els["zoom-in"].style.transform, "scale(0.6)");
    sc.render(0, 10);
    assert.equal(els["zoom-in"].style.transform, "scale(1)");
    assert.equal(els["fade-left"].style.opacity, "1");
  });
});

test("data-anim-distance overrides the slide distance but keeps the direction", () => {
  const left = h("p", { "data-anim": "fade-left", "data-anim-distance": "100" });
  const up = h("p", { "data-anim": "fade-up", "data-anim-distance": "0" });
  run([scene(left, up)], ({ sc }) => {
    sc.init(0);
    assert.equal(left.style.transform, "translate(-100px, 0px)");
    assert.equal(up.style.transform, "translate(0px, 0px)");
  });
});

test("data-anim-base is kept in front of the animated transform", () => {
  const el = h("p", { "data-anim": "fade-up", "data-anim-base": "translateX(-50%)" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    assert.equal(el.style.transform, "translateX(-50%) translate(0px, 28px)");
    sc.render(0, 1);
    assert.equal(el.style.transform, "translateX(-50%) translate(0px, 0px)");
  });
});

test("an inline element that gets a transform is promoted to inline-block; fade alone leaves it inline", () => {
  const moved = h("span", { "data-anim": "fade-up" }, computed({ display: "inline" }), "a");
  const faded = h("span", { "data-anim": "fade" }, computed({ display: "inline" }), "b");
  run([scene(moved, faded)], ({ sc }) => {
    sc.init(0);
    assert.equal(moved.style.display, "inline-block");
    assert.equal(faded.style.display, undefined);
  });
});

// ------------------------------------------------------------------ timing

test("delay and duration map virtual time to progress (linear ease)", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-delay": "1", "data-anim-duration": "2", "data-anim-ease": "linear" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 0.5);
    assert.equal(el.style.opacity, "0", "before the delay nothing moves");
    sc.render(0, 2);
    near(el.style.opacity, 0.5, "halfway through");
    sc.render(0, 3);
    assert.equal(el.style.opacity, "1");
    sc.render(0, 99);
    assert.equal(el.style.opacity, "1", "progress is clamped after the end");
  });
});

test("render(i, t) is a pure function of t (seeking backwards restores the earlier frame)", () => {
  const el = h("p", { "data-anim": "fade-up", "data-anim-ease": "linear" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 0.3);
    const at03 = { ...el.style };
    sc.render(0, 0.6);
    sc.render(0, 0.3);
    assert.deepEqual({ ...el.style }, at03);
  });
});

test("negative delay is clamped to 0; zero or negative duration is instant at the delay", () => {
  const neg = h("p", { "data-anim": "fade", "data-anim-delay": "-5", "data-anim-ease": "linear" });
  const inst = h("p", { "data-anim": "fade", "data-anim-delay": "1", "data-anim-duration": "0" });
  const negDur = h("p", { "data-anim": "fade", "data-anim-delay": "1", "data-anim-duration": "-3" });
  run([scene(neg, inst, negDur)], ({ sc }) => {
    sc.init(0);
    assert.equal(neg.style.opacity, "0", "clamped delay starts at t=0, not before");
    sc.render(0, 0.3);
    near(neg.style.opacity, 0.5);
    sc.render(0, 0.999);
    assert.equal(inst.style.opacity, "0");
    assert.equal(negDur.style.opacity, "0");
    sc.render(0, 1);
    assert.equal(inst.style.opacity, "1");
    assert.equal(negDur.style.opacity, "1");
  });
});

test("non-numeric delay/duration fall back to the defaults (0s / 0.6s)", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-delay": "soon", "data-anim-duration": "long", "data-anim-ease": "linear" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 0.3);
    near(el.style.opacity, 0.5);
  });
});

test("an unknown ease warns and falls back to outCubic", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-ease": "bouncy", "data-anim-duration": "1" });
  run([scene(el)], ({ info, sc }) => {
    assert.ok(info.warnings.some((w) => /unknown data-anim-ease="bouncy"/.test(w)), info.warnings.join("; "));
    sc.init(0);
    sc.render(0, 0.5);
    near(el.style.opacity, 1 - Math.pow(0.5, 3)); // outCubic(0.5) = 0.875
  });
});

// ----------------------------------------------------------------- stagger

test("stagger offsets each direct child by index × step, and nested [data-anim] moves with its child", () => {
  const inner = h("b", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" });
  const kids = [0, 1, 2].map(() => h("div", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" }));
  kids[1].children.push(inner);
  inner.parent = kids[1];
  const container = h("div", { "data-anim-stagger": "0.5" }, ...kids);
  run([scene(container)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 1);
    assert.equal(kids[0].style.opacity, "1");
    near(kids[1].style.opacity, 0.5);
    near(inner.style.opacity, 0.5, "nested element shares its child's offset");
    assert.equal(kids[2].style.opacity, "0");
  });
});

test("nested stagger: the outer container wins (README limitation)", () => {
  const deep = [0, 1].map(() => h("i", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" }));
  const innerContainer = h("div", { "data-anim-stagger": "10" }, ...deep);
  const first = h("div", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" });
  const outer = h("div", { "data-anim-stagger": "1" }, first, innerContainer);
  run([scene(outer)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 1.5);
    // both deep elements belong to outer child #1 → delay 1, not 10/20
    near(deep[0].style.opacity, 0.5);
    near(deep[1].style.opacity, 0.5);
  });
});

test("a scene root can itself carry data-anim and data-anim-stagger", () => {
  const kids = [0, 1].map(() => h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" }));
  const root = h("section", { "data-scene": "", "data-anim": "fade-left", "data-anim-stagger": "1" }, ...kids);
  run([root], ({ sc }) => {
    sc.init(0);
    assert.equal(root.style.transform, "translate(-56px, 0px)");
    sc.render(0, 1.5);
    assert.equal(kids[0].style.opacity, "1");
    near(kids[1].style.opacity, 0.5);
  });
});

// ---------------------------------------------------------------- count-up

test("count-up keeps prefix, suffix and decimals, counting from 0", () => {
  const money = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "$12.50");
  const pct = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "42%");
  const neg = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "-8 pts");
  const ver = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "v2.5 release");
  run([scene(money, pct, neg, ver)], ({ sc }) => {
    sc.init(0);
    assert.equal(money.textContent, "$0.00");
    assert.equal(pct.textContent, "0%");
    assert.equal(neg.textContent, "0 pts");
    assert.equal(ver.textContent, "v0.0 release");
    sc.render(0, 0.5);
    assert.equal(money.textContent, "$6.25");
    assert.equal(pct.textContent, "21%");
    assert.equal(neg.textContent, "-4 pts");
    sc.render(0, 1);
    assert.equal(money.textContent, "$12.50");
    assert.equal(pct.textContent, "42%");
    assert.equal(neg.textContent, "-8 pts");
    assert.equal(ver.textContent, "v2.5 release");
  });
});

test("count-up on text without a number leaves the text untouched", () => {
  const el = h("b", { "data-anim": "count-up" }, "N/A");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    assert.equal(el.textContent, "N/A");
    sc.render(0, 1);
    assert.equal(el.textContent, "N/A");
  });
});

test("count-up reads the text once at init, so re-rendering does not compound", () => {
  const el = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "100");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    for (const t of [0.5, 1, 0.25, 1]) sc.render(0, t);
    assert.equal(el.textContent, "100");
  });
});

test("count-up's last frame shows the original text, thousands separators included (\"1,234\" ends as \"1,234\")", () => {
  const el = h("b", { "data-anim": "count-up" }, "1,234");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 10);
    assert.equal(el.textContent, "1,234");
  });
});

test("count-up's last frame shows the original text, leading zeros included (\"007\" ends as \"007\")", () => {
  const el = h("b", { "data-anim": "count-up" }, "007");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 10);
    assert.equal(el.textContent, "007");
  });
});

test("count-up drops separators only while counting, restores them on the last frame, and counts again when seeking back", () => {
  const el = h("b", { "data-anim": "count-up", "data-anim-ease": "linear", "data-anim-duration": "1" }, "$1,234.50 USD");
  const back = h("b", { "data-anim": "count-up", "data-anim-ease": "outBack", "data-anim-duration": "1" }, "12,000");
  run([scene(el, back)], ({ sc }) => {
    sc.init(0);
    assert.equal(el.textContent, "$0.00 USD");
    sc.render(0, 0.5);
    assert.equal(el.textContent, "$617.25 USD");
    sc.render(0, 1);
    assert.equal(el.textContent, "$1,234.50 USD");
    assert.equal(back.textContent, "12,000", "an overshooting ease still ends on the original text");
    sc.render(0, 0.5);
    assert.equal(el.textContent, "$617.25 USD");
  });
});

test("count-up ends on the original text even when the animation fills the scene exactly (float rounding must not matter)", () => {
  // (t - delay) / duration lands on 0.9999999999999998 for these, so a bare p >= 1 check misses the last frame
  const cases = [
    { delay: "0.05", dur: "0.55", t: 0.6 },
    { delay: "0.05", dur: "0.65", t: 0.7 },
    { delay: "0.05", dur: "0.8", t: 0.85 },
  ];
  const els = cases.map((c) => h("b", { "data-anim": "count-up", "data-anim-delay": c.delay, "data-anim-duration": c.dur }, "1,234"));
  // stagger: the 4th child starts at 3 * 0.2 = 0.6000000000000001
  const kids = [0, 1, 2, 3].map(() => h("b", { "data-anim": "count-up" }, "1,234"));
  const container = h("div", { "data-anim-stagger": "0.2" }, ...kids);
  run([scene(...els, container)], ({ sc }) => {
    sc.init(0);
    cases.forEach((c, i) => {
      const p = (c.t - Number(c.delay)) / Number(c.dur);
      assert.ok(p < 1, `precondition: float progress is below 1 (${p})`);
      sc.render(0, c.t);
      assert.equal(els[i].textContent, "1,234", `delay ${c.delay}, duration ${c.dur}, t ${c.t}`);
    });
    sc.render(0, 1.2);
    assert.equal(kids[3].textContent, "1,234", "4th stagger child ends exactly at 1.2");
  });
});

test("count-up's last frame writes back the original text itself, surrounding whitespace included", () => {
  const el = h("b", { "data-anim": "count-up" }, "\n  1,234\n");
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 0.3);
    assert.equal(el.textContent, "1080");
    sc.render(0, 10);
    assert.equal(el.textContent, "\n  1,234\n");
  });
});

// ------------------------------------------------------- draw / highlight

test("draw sets stroke-dasharray to the path length and runs the offset to 0", () => {
  const line = h("path", { "data-anim": "draw", "data-anim-ease": "linear", "data-anim-duration": "1" }, computed({ totalLength: 200 }));
  run([scene(line)], ({ sc }) => {
    sc.init(0);
    assert.equal(line.style.strokeDasharray, "200");
    assert.equal(line.style.strokeDashoffset, "200");
    sc.render(0, 0.25);
    assert.equal(line.style.strokeDashoffset, "150");
    sc.render(0, 1);
    assert.equal(line.style.strokeDashoffset, "0");
  });
});

test("draw on an element without getTotalLength is a no-op instead of a crash", () => {
  const div = h("div", { "data-anim": "draw" });
  run([scene(div)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 1);
    assert.equal(div.style.strokeDashoffset, undefined);
  });
});

test("highlight tweens from the computed color to data-anim-color (hex, short hex, rgb space syntax)", () => {
  const ease = { "data-anim-ease": "linear", "data-anim-duration": "1" };
  const hex = h("em", { "data-anim": "highlight", "data-anim-color": "#ff0000", ...ease }, computed({ color: "rgb(0, 0, 255)" }));
  const short = h("em", { "data-anim": "highlight", "data-anim-color": "#0f0", ...ease });
  const modern = h("em", { "data-anim": "highlight", "data-anim-color": "rgb(10 20 30 / 50%)", ...ease });
  run([scene(hex, short, modern)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(hex.style.color, "rgb(0, 0, 255)");
    sc.render(0, 0.5);
    assert.equal(hex.style.color, "rgb(128, 0, 128)");
    sc.render(0, 1);
    assert.equal(hex.style.color, "rgb(255, 0, 0)");
    assert.equal(short.style.color, "rgb(0, 255, 0)");
    assert.equal(modern.style.color, "rgb(10, 20, 30)");
  });
});

test("highlight with a missing or invalid color warns and leaves the color alone", () => {
  const none = h("em", { "data-anim": "highlight" });
  const named = h("em", { "data-anim": "highlight", "data-anim-color": "red" });
  const eight = h("em", { "data-anim": "highlight", "data-anim-color": "#ff000080" });
  run([scene(none, named, eight)], ({ info, sc }) => {
    const n = info.warnings.filter((w) => /highlight without a valid data-anim-color/.test(w)).length;
    assert.equal(n, 3, info.warnings.join("; "));
    sc.init(0);
    sc.render(0, 1);
    for (const el of [none, named, eight]) assert.equal(el.style.color, undefined);
  });
});

test("a malformed hex like \"#1z2z3z\" is rejected with a warning instead of half-parsed as rgb(1, 2, 3)", () => {
  const el = h("em", { "data-anim": "highlight", "data-anim-color": "#1z2z3z" });
  run([scene(el)], ({ info }) => {
    assert.ok(info.warnings.some((w) => /highlight without a valid data-anim-color/.test(w)), "expected a warning for an invalid hex color");
  });
});

test("hex colors: every digit must be hex, with or without #, upper or lower case", () => {
  const ease = { "data-anim-duration": "0" };
  const bad = ["#12g", "#ff00zz", "#fff0", "##fff"].map((c) => h("em", { "data-anim": "highlight", "data-anim-color": c, ...ease }));
  const upper = h("em", { "data-anim": "highlight", "data-anim-color": "#FF8000", ...ease });
  const bare = h("em", { "data-anim": "highlight", "data-anim-color": "0f0", ...ease });
  run([scene(...bad, upper, bare)], ({ info, sc }) => {
    assert.equal(info.warnings.filter((w) => /highlight without a valid data-anim-color/.test(w)).length, 4, info.warnings.join("; "));
    sc.init(0);
    for (const el of bad) assert.equal(el.style.color, undefined);
    assert.equal(upper.style.color, "rgb(255, 128, 0)");
    assert.equal(bare.style.color, "rgb(0, 255, 0)");
  });
});

test("percentage rgb() is read as a share of 255 (\"rgb(100% 0% 0%)\" is red, not rgb(100, 0, 0))", () => {
  const el = h("em", { "data-anim": "highlight", "data-anim-color": "rgb(100% 0% 0%)" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 10);
    assert.equal(el.style.color, "rgb(255, 0, 0)");
  });
});

test("percentage channels work in comma syntax and mixed with an alpha", () => {
  const ease = { "data-anim-duration": "0" };
  const comma = h("em", { "data-anim": "highlight", "data-anim-color": "rgba(0%, 50%, 100%, 0.5)", ...ease });
  const slash = h("em", { "data-anim": "highlight", "data-anim-color": "rgb(20% 40% 60% / 50%)", ...ease });
  run([scene(comma, slash)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(comma.style.color, "rgb(0, 128, 255)");
    assert.equal(slash.style.color, "rgb(51, 102, 153)");
  });
});

// --------------------------------------------------------- rotate / scale

test("data-anim-rotate and data-anim-scale accept \"from to\" and \"from\" forms", () => {
  const rot = h("p", { "data-anim": "fade", "data-anim-rotate": "9 -1.6" });
  const rotOne = h("p", { "data-anim": "fade", "data-anim-rotate": "12" });
  const sc1 = h("p", { "data-anim": "fade", "data-anim-scale": "0.8" });
  const sc2 = h("p", { "data-anim": "fade", "data-anim-scale": "2 1.5" });
  run([scene(rot, rotOne, sc1, sc2)], ({ sc }) => {
    sc.init(0);
    assert.equal(rot.style.transform, "rotate(9deg)");
    assert.equal(rotOne.style.transform, "rotate(12deg)");
    assert.equal(sc1.style.transform, "scale(0.8)");
    assert.equal(sc2.style.transform, "scale(2)");
    sc.render(0, 10);
    near(/rotate\((.+)deg\)/.exec(rot.style.transform)[1], -1.6); // lerp leaves float noise
    assert.equal(rotOne.style.transform, "rotate(0deg)");
    assert.equal(sc1.style.transform, "scale(1)");
    assert.equal(sc2.style.transform, "scale(1.5)");
  });
});

test("leading whitespace in data-anim-scale is ignored (\" 0.8\" still ends at scale(1))", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-scale": " 0.8" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 10);
    assert.equal(el.style.transform, "scale(1)");
  });
});

test("leading whitespace in data-anim-rotate is ignored (\" 9 -1.6\" still ends at -1.6deg)", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-rotate": " 9 -1.6" });
  run([scene(el)], ({ sc }) => {
    sc.init(0);
    sc.render(0, 10);
    near(/rotate\((.+)deg\)/.exec(el.style.transform)[1], -1.6);
  });
});

test("trailing whitespace in data-anim-scale is ignored (\"0.8 \" ends at scale(1), not scale(0))", () => {
  const el = h("p", { "data-anim": "fade", "data-anim-scale": "0.8 " });
  run([scene(el)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(el.style.transform, "scale(0.8)");
    sc.render(0, 10);
    assert.equal(el.style.transform, "scale(1)");
  });
});

test("rotate/scale values with whitespace on both sides and runs of spaces, tabs or newlines in between parse like the trimmed value", () => {
  const rot = h("p", { "data-anim": "fade", "data-anim-rotate": "\t 9 \n  -1.6  " });
  const scl = h("p", { "data-anim": "fade", "data-anim-scale": "  2 \t\t 1.5\n" });
  const rotOne = h("p", { "data-anim": "fade", "data-anim-rotate": " 12 " });
  run([scene(rot, scl, rotOne)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(rot.style.transform, "rotate(9deg)");
    assert.equal(scl.style.transform, "scale(2)");
    assert.equal(rotOne.style.transform, "rotate(12deg)");
    sc.render(0, 10);
    near(/rotate\((.+)deg\)/.exec(rot.style.transform)[1], -1.6);
    assert.equal(scl.style.transform, "scale(1.5)");
    assert.equal(rotOne.style.transform, "rotate(0deg)");
  });
});

test("a non-numeric data-anim-scale does not write scale(NaN) silently", () => {
  const el = h("p", { "data-anim": "fade-up", "data-anim-scale": "big" });
  run([scene(el)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, ['invalid data-anim-scale="big" (expected "from" or "from to" numbers; ignored)']);
    sc.init(0);
    assert.equal(el.style.transform, "translate(0px, 28px)", "the slide is kept, the bad scale is dropped");
    sc.render(0, 10);
    assert.equal(el.style.transform, "translate(0px, 0px)");
  });
});

test("an unreadable data-anim-scale / data-anim-rotate warns and falls back to the default (preset value or no extra channel)", () => {
  const zoom = h("p", { "data-anim": "zoom-in", "data-anim-scale": "0.8 x" });
  const empty = h("p", { "data-anim": "fade", "data-anim-scale": "  " });
  const word = h("p", { "data-anim": "fade", "data-anim-rotate": "abc" });
  const half = h("p", { "data-anim": "fade", "data-anim-rotate": "9 x" });
  const three = h("p", { "data-anim": "fade", "data-anim-rotate": "1 2 3" });
  run([scene(zoom, empty, word, half, three)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, [
      'invalid data-anim-scale="0.8 x" (expected "from" or "from to" numbers; ignored)',
      'invalid data-anim-scale="  " (expected "from" or "from to" numbers; ignored)',
      'invalid data-anim-rotate="abc" (expected "from" or "from to" numbers; ignored)',
      'invalid data-anim-rotate="9 x" (expected "from" or "from to" numbers; ignored)',
      'invalid data-anim-rotate="1 2 3" (expected "from" or "from to" numbers; ignored)',
    ]);
    sc.init(0);
    assert.equal(zoom.style.transform, "scale(0.6)", "zoom-in keeps its own scale");
    for (const el of [empty, word, half, three]) {
      assert.equal(el.style.transform, undefined, "no transform is written");
      assert.equal(el.style.opacity, "0");
    }
    sc.render(0, 10);
    assert.equal(zoom.style.transform, "scale(1)");
  });
});

test("other data-anim values are read with surrounding whitespace removed (preset name, ease, numbers)", () => {
  const el = h("p", { "data-anim": " fade-up ", "data-anim-ease": " linear\n", "data-anim-duration": " 1 ", "data-anim-delay": "\t0 ", "data-anim-distance": " 10 " });
  const hl = h("em", { "data-anim": "highlight ", "data-anim-color": " #ff0000 ", "data-anim-duration": "0" });
  run([scene(el, hl)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(el.style.transform, "translate(0px, 10px)");
    sc.render(0, 0.5);
    assert.equal(el.style.opacity, "0.5", "linear ease, 1s duration");
    assert.equal(hl.style.color, "rgb(255, 0, 0)");
  });
});

test("an unreadable number in data-anim-delay / -duration / -distance / -stagger warns and uses the default instead of 0", () => {
  const slide = h("p", { "data-anim": "fade-up", "data-anim-distance": "far", "data-anim-delay": "soon", "data-anim-duration": "slow" });
  const kids = [h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" }), h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" })];
  const container = h("div", { "data-anim-stagger": "x" }, ...kids);
  run([scene(slide, container)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, [
      'invalid data-anim-delay="soon" (expected a number, optionally with s or ms; using the default)',
      'invalid data-anim-duration="slow" (expected a number, optionally with s or ms; using the default)',
      'invalid data-anim-distance="far" (expected a number, optionally with px; using the default)',
      'invalid data-anim-stagger="x" (expected a number, optionally with s or ms; using the default)',
    ]);
    sc.init(0);
    assert.equal(slide.style.transform, "translate(0px, 28px)", "preset distance, not 0");
    sc.render(0, 0.6); // default delay 0 + default duration 0.6
    assert.equal(slide.style.opacity, "1");
    sc.render(0, 0.5);
    assert.equal(kids[0].style.opacity, "0.5");
    assert.equal(kids[1].style.opacity, "0.4", "default stagger step 0.1");
  });
});

test("delay / duration / stagger take plain seconds or an s / ms unit; distance takes plain px or a px unit", () => {
  const ms = h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-delay": "200ms", "data-anim-duration": " 500ms " });
  const sec = h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-delay": "0.5s", "data-anim-duration": "1.5s" });
  const plain = h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-delay": "1e-1", "data-anim-duration": ".5" });
  const px = h("p", { "data-anim": "fade-left", "data-anim-distance": "20px" });
  const kids = [h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" }), h("p", { "data-anim": "fade", "data-anim-ease": "linear", "data-anim-duration": "1" })];
  const container = h("div", { "data-anim-stagger": "250ms" }, ...kids);
  run([scene(ms, sec, plain, px, container)], ({ info, sc }) => {
    assert.deepEqual(info.warnings, []);
    sc.init(0);
    assert.equal(px.style.transform, "translate(-20px, 0px)");
    sc.render(0, 0.45); // ms: starts at 0.2 s, lasts 0.5 s -> 0.25 / 0.5
    near(ms.style.opacity, 0.5, "200ms delay + 500ms duration");
    near(sec.style.opacity, 0, "0.5s delay not reached yet");
    sc.render(0, 1.0); // sec: (1.0 - 0.5) / 1.5
    near(sec.style.opacity, 1 / 3, "0.5s delay + 1.5s duration");
    near(plain.style.opacity, 1, "plain numbers still mean seconds");
    sc.render(0, 0.5);
    near(kids[0].style.opacity, 0.5);
    near(kids[1].style.opacity, 0.25, "250ms stagger step");
  });
});

test("a unit or trailing text on delay / duration / stagger / distance is not silently cut off: it warns and uses the default", () => {
  const bad = [
    h("p", { "data-anim": "fade-up", "data-anim-delay": "2x" }),
    h("p", { "data-anim": "fade-up", "data-anim-duration": "1.5em" }),
    h("p", { "data-anim": "fade-up", "data-anim-delay": "10 20" }),
    h("p", { "data-anim": "fade-up", "data-anim-distance": "10 20" }),
    h("p", { "data-anim": "fade-up", "data-anim-distance": "2s" }),
    h("p", { "data-anim": "fade-up", "data-anim-duration": "20px" }),
    h("p", { "data-anim": "fade-up", "data-anim-delay": "0x10" }),
    h("p", { "data-anim": "fade-up", "data-anim-duration": "1,5" }),
    h("p", { "data-anim": "fade-up", "data-anim-delay": "1e999" }),
  ];
  const container = h("div", { "data-anim-stagger": "0.2s 0.3s" }, h("p", { "data-anim": "fade-up" }));
  run([scene(...bad, container)], ({ info, sc }) => {
    assert.equal(info.warnings.length, bad.length + 1, info.warnings.join(" | "));
    for (const w of info.warnings) assert.match(w, /^invalid data-anim-(delay|duration|distance|stagger)="[^"]*" \(expected a number.*; using the default\)$/);
    sc.init(0);
    // defaults: delay 0, duration 0.6, preset distance 28
    for (const el of bad) assert.equal(el.style.transform, "translate(0px, 28px)");
    sc.render(0, 0.6);
    for (const el of bad) assert.equal(el.style.opacity, "1", "default delay 0 + default duration 0.6, not 2 s / 200 s / instant");
  });
});

// ------------------------------------------------- scenes / validation scan

test("scene count, unknown data-anim warnings, and out-of-range indexes", () => {
  const typo = h("p", { "data-anim": "fade-in" });
  run([scene(h("p", { "data-anim": "fade" })), scene(typo), h("div", { "data-anim": "nope-outside-scene" })], ({ info, sc }) => {
    assert.equal(info.scenes, 2);
    assert.equal(sc.count, 2);
    assert.deepEqual(info.warnings, ['unknown data-anim="fade-in"'], "elements outside any scene are not scanned");
    sc.init(1);
    assert.deepEqual(typo.style, {}, "an unknown preset animates nothing");
    assert.doesNotThrow(() => sc.init(5));
    assert.doesNotThrow(() => sc.render(5, 1));
  });
});

test("render before init paints nothing for that scene", () => {
  const el = h("p", { "data-anim": "fade" });
  run([scene(el)], ({ sc }) => {
    sc.render(0, 0);
    assert.deepEqual(el.style, {});
  });
});

test("no scenes: the engine reports 0 and does not throw", () => {
  run([h("div", {}, "just a page")], ({ info }) => {
    assert.equal(info.scenes, 0);
  });
});
