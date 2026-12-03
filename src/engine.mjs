// Scene animation engine — runs INSIDE the browser page.
//
// `installSceneEngine` is self-contained (no imports / no outer-scope refs) so it
// can be passed straight to Playwright's page.evaluate(). It reads declarative
// `data-anim` attributes off the HTML, so any deck can drive motion without JS.
//
// It exposes window.__scenecast with:
//   count      number of scenes found
//   init(i)    preprocess scene i and paint its t=0 frame
//   render(i,t) paint scene i at virtual time t (seconds, scene-local)
//
// Animation is seek-based: render(i, t) is a pure function of t, so frame capture
// is deterministic and reproducible. No CSS transitions are used.

export function installSceneEngine(sceneSelector) {
  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const lerp = (a, b, e) => a + (b - a) * e;
  // data-anim-delay / -duration / -stagger / -distance: a plain number, or a
  // number with one unit (s / ms for times, px for distance). Anything else,
  // trailing text included, reads as null so it can be warned about and replaced
  // by the default instead of being cut off like parseFloat would ("200ms" -> 200).
  const NUM = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";
  const unitNum = (v, units) => {
    const m = String(v).trim().match(new RegExp(`^(${NUM})(${units})?$`, "i"));
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? [n, (m[2] || "").toLowerCase()] : null;
  };
  const seconds = (v) => {
    const r = unitNum(v, "ms|s");
    return r ? (r[1] === "ms" ? r[0] / 1000 : r[0]) : null;
  };
  const pixels = (v) => {
    const r = unitNum(v, "px");
    return r ? r[0] : null;
  };
  const num = (v, d, read = seconds) => {
    const n = v == null ? null : read(v);
    return n == null ? d : n;
  };
  // data-anim* values are read with surrounding whitespace removed.
  const clean = (v) => (v == null ? v : String(v).trim());
  // True when a numeric attribute is present but cannot be read.
  const badNum = (v, read = seconds) => v != null && read(v) == null;
  // Space-separated attribute values ("from to"): surrounding whitespace is
  // ignored and any run of whitespace separates values, so " 0.8", "0.8 " and
  // "9   -1.6" read the same as their trimmed form.
  const words = (v) => {
    const s = String(v).trim();
    return s ? s.split(/\s+/) : [];
  };
  // data-anim-rotate / data-anim-scale: "from" or "from to" numbers. Anything
  // else is null; the scan below warns about it and specOf ignores it, so the
  // element keeps its preset's value instead of animating to NaN or 0.
  const pair = (v) => {
    const p = words(v).map(Number);
    return p.length >= 1 && p.length <= 2 && p.every(Number.isFinite) ? p : null;
  };

  const EASES = {
    linear: (p) => p,
    outQuad: (p) => 1 - (1 - p) * (1 - p),
    outCubic: (p) => 1 - Math.pow(1 - p, 3),
    outQuint: (p) => 1 - Math.pow(1 - p, 5),
    outBack: (p) => {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
    },
  };

  // Preset name -> animated channels. Distances are defaults, overridable by
  // data-anim-distance. count/draw/color are resolved per element at prep time.
  const PRESETS = {
    fade: { opacity: [0, 1] },
    "fade-up": { opacity: [0, 1], y: [28, 0] },
    "fade-down": { opacity: [0, 1], y: [-28, 0] },
    "fade-left": { opacity: [0, 1], x: [-56, 0] },
    "fade-right": { opacity: [0, 1], x: [56, 0] },
    "zoom-in": { opacity: [0, 1], scale: [0.6, 1] },
    "count-up": { count: true },
    draw: { draw: true },
    highlight: { color: true },
  };

  const warnings = [];

  // Accepts rgb()/rgba() (comma or modern space syntax, numbers or percentages)
  // and #rgb / #rrggbb.
  const parseColor = (str) => {
    if (!str) return null;
    const s = str.trim();
    const rgb = s.match(/rgba?\(([^)]+)\)/i);
    if (rgb) {
      // A channel may be a number (0-255) or a percentage (100% = 255).
      const channel = (tok) => (tok.endsWith("%") ? (parseFloat(tok) * 255) / 100 : parseFloat(tok));
      const parts = rgb[1].trim().split(/[\s,/]+/).map(channel).filter((n) => !Number.isNaN(n));
      if (parts.length >= 3) return [parts[0], parts[1], parts[2]];
      return null;
    }
    // Every digit must be hex: parseInt alone stops at the first bad digit and
    // would read "#1z2z3z" as rgb(1, 2, 3). Invalid hex -> null (highlight warns / no-ops).
    const hexMatch = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!hexMatch) return null;
    const hex = hexMatch[1];
    const step = hex.length / 3;
    return [0, 1, 2].map((i) => {
      const part = hex.substr(i * step, step);
      return parseInt(step === 1 ? part + part : part, 16);
    });
  };

  const specOf = (el) => {
    const preset = PRESETS[clean(el.dataset.anim)] || {};
    const spec = { ...preset };
    spec.delay = Math.max(0, num(el.dataset.animDelay, 0));
    spec.dur = num(el.dataset.animDuration, 0.6); // <= 0 handled at render time (instant)
    spec.ease = clean(el.dataset.animEase) || "outCubic";
    spec.base = clean(el.dataset.animBase) || "";
    if (el.dataset.animDistance != null && !badNum(el.dataset.animDistance, pixels)) {
      const d = num(el.dataset.animDistance, 0, pixels);
      if (spec.x) spec.x = [Math.sign(spec.x[0]) * d, 0];
      if (spec.y) spec.y = [Math.sign(spec.y[0]) * d, 0];
    }
    // optional extra channels, usable on top of any preset
    const rotate = el.dataset.animRotate != null ? pair(el.dataset.animRotate) : null;
    if (rotate) spec.rotate = rotate.length === 2 ? rotate : [rotate[0], 0];
    const scale = el.dataset.animScale != null ? pair(el.dataset.animScale) : null;
    if (scale) spec.scale = scale.length === 2 ? scale : [scale[0], 1];
    return spec;
  };

  // Per-element preprocessed data (count targets, line length, color endpoints).
  const meta = new Map();

  const prepEl = (el, spec) => {
    if (spec.count) {
      const raw = (el.textContent || "").trim();
      // optional non-digit prefix (non-greedy), signed integer/decimal, trailing unit
      const m = raw.match(/^(\D*?)(-?\d[\d,]*(?:\.\d+)?)(.*)$/);
      if (m) {
        const numStr = m[2].replace(/,/g, "");
        const dot = numStr.indexOf(".");
        meta.set(el, {
          original: el.textContent, // shown as-is on the last frame
          prefix: m[1],
          target: parseFloat(numStr),
          decimals: dot >= 0 ? numStr.length - dot - 1 : 0,
          suffix: m[3],
        });
      } else {
        // no number to count: leave text untouched
        meta.set(el, { prefix: raw, target: 0, decimals: 0, suffix: "", static: true });
      }
    }
    if (spec.draw && typeof el.getTotalLength === "function") {
      meta.set(el, { len: el.getTotalLength() });
    }
    if (spec.color) {
      const to = parseColor(el.dataset.animColor);
      if (to) {
        meta.set(el, { from: parseColor(getComputedStyle(el).color) || [0, 0, 0], to });
      } else {
        spec.color = false; // no/invalid target color -> nothing to animate
      }
    }
  };

  // e is the eased progress; done is true once the animation has finished
  // (p >= 1), which count-up uses to restore the author's own text.
  const applyEl = (el, spec, e, done) => {
    if (spec.opacity) el.style.opacity = String(lerp(spec.opacity[0], spec.opacity[1], e));
    const tf = [];
    if (spec.base) tf.push(spec.base);
    if (spec.x || spec.y) {
      const x = spec.x ? lerp(spec.x[0], spec.x[1], e) : 0;
      const y = spec.y ? lerp(spec.y[0], spec.y[1], e) : 0;
      tf.push(`translate(${x}px, ${y}px)`);
    }
    if (spec.scale) tf.push(`scale(${lerp(spec.scale[0], spec.scale[1], e)})`);
    if (spec.rotate) tf.push(`rotate(${lerp(spec.rotate[0], spec.rotate[1], e)}deg)`);
    if (tf.length) {
      // transforms have no effect on inline elements; promote to inline-block.
      // NOTE: this can change wrapping/baseline — see README "inline elements".
      if (getComputedStyle(el).display === "inline") el.style.display = "inline-block";
      el.style.transform = tf.join(" ");
    }
    if (spec.color) {
      const m = meta.get(el);
      if (m && m.from && m.to) {
        const r = Math.round(lerp(m.from[0], m.to[0], e));
        const g = Math.round(lerp(m.from[1], m.to[1], e));
        const b = Math.round(lerp(m.from[2], m.to[2], e));
        el.style.color = `rgb(${r}, ${g}, ${b})`;
      }
    }
    if (spec.count) {
      const m = meta.get(el);
      if (m && !m.static) {
        // While counting, the number is rebuilt with toFixed() (thousands
        // separators and leading zeros are dropped); the last frame shows the
        // original text exactly, so "1,234" ends as "1,234" and "007" as "007".
        if (done) {
          el.textContent = m.original;
        } else {
          const v = lerp(0, m.target, e);
          el.textContent = `${m.prefix}${v.toFixed(m.decimals)}${m.suffix}`;
        }
      }
    }
    if (spec.draw) {
      const m = meta.get(el);
      if (m) {
        el.style.strokeDasharray = String(m.len);
        el.style.strokeDashoffset = String(m.len * (1 - e));
      }
    }
  };

  // Collect animated items in a scene, expanding data-anim-stagger containers
  // (each DIRECT child gets an incremental offset, shared by that child and any
  // [data-anim] inside it — so a card and its count-up move as one staggered unit).
  // Nested stagger containers: the outer one wins; inner is ignored (see README).
  const collectItems = (scene) => {
    const items = [];
    const staggered = new Set();
    const staggerContainers = [
      ...(scene.matches("[data-anim-stagger]") ? [scene] : []),
      ...scene.querySelectorAll("[data-anim-stagger]"),
    ];
    for (const container of staggerContainers) {
      const step = num(container.dataset.animStagger, 0.1);
      [...container.children].forEach((child, i) => {
        const targets = [];
        if (child.matches("[data-anim]")) targets.push(child);
        targets.push(...child.querySelectorAll("[data-anim]"));
        for (const el of targets) {
          if (staggered.has(el)) continue;
          staggered.add(el);
          const spec = specOf(el);
          spec.delay += i * step;
          items.push({ el, spec });
        }
      });
    }
    const animatedElements = [
      ...(scene.matches("[data-anim]") ? [scene] : []),
      ...scene.querySelectorAll("[data-anim]"),
    ];
    for (const el of animatedElements) {
      if (staggered.has(el)) continue;
      items.push({ el, spec: specOf(el) });
    }
    return items;
  };

  const scenes = [...document.querySelectorAll(sceneSelector)];
  const itemsByScene = new Map();

  const renderScene = (scene, t) => {
    const items = itemsByScene.get(scene) || [];
    for (const { el, spec } of items) {
      const start = spec.delay;
      // dur <= 0 => instant: fully applied once t reaches start
      const p = spec.dur > 0 ? clamp01((t - start) / spec.dur) : (t >= start ? 1 : 0);
      const e = (EASES[spec.ease] || EASES.outCubic)(p);
      // tolerance: (t - start) / dur can land a hair under 1 when the animation ends exactly at t
      applyEl(el, spec, e, p >= 1 - 1e-9);
    }
  };

  // Up-front validation scan so typos surface as warnings (returned to the host).
  for (const scene of scenes) {
    const animatedElements = [
      ...(scene.matches("[data-anim]") ? [scene] : []),
      ...scene.querySelectorAll("[data-anim]"),
    ];
    for (const el of animatedElements) {
      const anim = clean(el.dataset.anim);
      if (!PRESETS[anim]) warnings.push(`unknown data-anim="${el.dataset.anim}"`);
      if (clean(el.dataset.animEase) && !EASES[clean(el.dataset.animEase)]) {
        warnings.push(`unknown data-anim-ease="${el.dataset.animEase}" (falling back to outCubic)`);
      }
      if (anim === "highlight" && !parseColor(el.dataset.animColor)) {
        warnings.push(`highlight without a valid data-anim-color is a no-op`);
      }
      for (const [key, name] of [["animScale", "data-anim-scale"], ["animRotate", "data-anim-rotate"]]) {
        const v = el.dataset[key];
        if (v != null && !pair(v)) warnings.push(`invalid ${name}="${v}" (expected "from" or "from to" numbers; ignored)`);
      }
      for (const [key, name, read, unit] of [["animDelay", "data-anim-delay", seconds, "s or ms"], ["animDuration", "data-anim-duration", seconds, "s or ms"], ["animDistance", "data-anim-distance", pixels, "px"]]) {
        if (badNum(el.dataset[key], read)) warnings.push(`invalid ${name}="${el.dataset[key]}" (expected a number, optionally with ${unit}; using the default)`);
      }
    }
    const staggerContainers = [
      ...(scene.matches("[data-anim-stagger]") ? [scene] : []),
      ...scene.querySelectorAll("[data-anim-stagger]"),
    ];
    for (const el of staggerContainers) {
      if (badNum(el.dataset.animStagger)) warnings.push(`invalid data-anim-stagger="${el.dataset.animStagger}" (expected a number, optionally with s or ms; using the default)`);
    }
  }

  window.__scenecast = {
    count: scenes.length,
    init: (i) => {
      const scene = scenes[i];
      if (!scene) return;
      const items = collectItems(scene);
      for (const { el, spec } of items) prepEl(el, spec);
      itemsByScene.set(scene, items);
      renderScene(scene, 0);
    },
    render: (i, t) => {
      const scene = scenes[i];
      if (scene) renderScene(scene, t);
    },
  };

  return { scenes: scenes.length, warnings };
}
