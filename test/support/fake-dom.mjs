// A tiny DOM stand-in, just enough for src/engine.mjs to run under plain Node.
//
// The engine only ever queries attribute-presence selectors ("[data-scene]",
// "[data-anim]", "[data-anim-stagger]"), reads `dataset`, `textContent`,
// `children`, `getComputedStyle(el).display/.color` and `getTotalLength()`, and
// writes `el.style.*` / `el.textContent`. Nothing else is modelled on purpose:
// if the engine starts depending on more of the DOM, these tests should fail
// loudly rather than pass against a fake that silently guesses.

const toKebab = (prop) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function parseSelector(sel) {
  const m = /^\[([a-z0-9-]+)\]$/i.exec(String(sel).trim());
  if (!m) throw new Error(`fake-dom only supports "[attr]" selectors, got: ${sel}`);
  return m[1];
}

export class FakeElement {
  constructor(tag, attrs = {}, children = [], extra = {}) {
    this.tagName = tag.toUpperCase();
    this.attributes = new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)]));
    this.children = [];
    this.parent = null;
    this._text = "";
    this.style = {};
    this.computed = { display: extra.display ?? "block", color: extra.color ?? "rgb(0, 0, 0)" };
    if (extra.totalLength != null) this.getTotalLength = () => extra.totalLength;
    for (const c of children) {
      if (typeof c === "string") this._text += c;
      else {
        c.parent = this;
        this.children.push(c);
      }
    }
    const self = this;
    this.dataset = new Proxy(
      {},
      {
        get(_, prop) {
          if (typeof prop !== "string") return undefined;
          const v = self.attributes.get(`data-${toKebab(prop)}`);
          return v === undefined ? undefined : v;
        },
        has(_, prop) {
          return typeof prop === "string" && self.attributes.has(`data-${toKebab(prop)}`);
        },
      },
    );
  }

  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join("");
  }

  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  matches(sel) {
    return this.attributes.has(parseSelector(sel));
  }

  descendants() {
    const out = [];
    for (const c of this.children) out.push(c, ...c.descendants());
    return out;
  }

  querySelectorAll(sel) {
    const attr = parseSelector(sel);
    return this.descendants().filter((el) => el.attributes.has(attr));
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

// h("section", { "data-scene": "" }, h("p", { "data-anim": "fade" }, "hi"))
export function h(tag, attrs = {}, ...children) {
  let extra = {};
  if (children.length && children[0] && children[0].__extra) extra = children.shift();
  return new FakeElement(tag, attrs, children, extra);
}

// Extra, non-attribute state for an element: computed display/color, SVG length.
export const computed = (extra) => ({ __extra: true, ...extra });

// The globals the engine touches, bound to `root` (a <body>-like element).
// `window` is a fresh object so window.__scenecast lives per page.
export function createFakeGlobals(root) {
  return {
    document: {
      querySelectorAll: (sel) => root.querySelectorAll(sel),
      querySelector: (sel) => root.querySelector(sel),
    },
    window: {},
    getComputedStyle: (el) => ({ ...el.computed, ...(el.style.display ? { display: el.style.display } : {}) }),
  };
}

// Run `fn` synchronously with `globals` installed, then restore what was there.
// Lets several fake pages coexist in one process (concurrent renders).
export function withFakeGlobals(globals, fn) {
  const saved = {};
  for (const k of Object.keys(globals)) {
    saved[k] = Object.prototype.hasOwnProperty.call(globalThis, k) ? globalThis[k] : undefined;
    globalThis[k] = globals[k];
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
}

// Install the globals around `root` until the returned uninstall is called.
export function installFakeDom(root) {
  const globals = createFakeGlobals(root);
  const saved = {};
  for (const k of Object.keys(globals)) {
    saved[k] = Object.prototype.hasOwnProperty.call(globalThis, k) ? globalThis[k] : undefined;
    globalThis[k] = globals[k];
  }
  return () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  };
}

// A serialisable snapshot of every element's mutable state under `el` — used
// as a stand-in for a screenshot so identical states give identical "frames".
export function snapshot(el) {
  return JSON.stringify({
    tag: el.tagName,
    text: el._text,
    style: el.style,
    children: el.children.map((c) => JSON.parse(snapshot(c))),
  });
}
