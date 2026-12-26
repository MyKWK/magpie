// The desktop window at 659px shows both horizontal strips. A press on
// the current pick moves its thumb, but only release can change the page
// or write a setting. Use real mouse events through the window's scripts.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");
const { watchSettingsReads, settingsDrawn } = require("./reader.cjs");

const assets = process.env.MAGPIE_ASSETS || path.resolve(__dirname, "../assets");

function serve(lang, saves) {
  const settings = { lang, theme: "light", guideHidden: true };
  return async (route) => {
    const req = route.request(), p = new URL(req.url()).pathname;
    const json = (data) => route.fulfill({ json: data });
    if (p === "/boot.js") return route.fulfill({ contentType: "text/javascript", body: "window.bootPrefs=" + JSON.stringify(settings) });
    if (p === "/wails/runtime.js") return route.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (p === "/api/state") return json({ agents: [], profiles: [], settings });
    if (p === "/api/settings") {
      if (req.method() === "POST") {
        Object.assign(settings, req.postDataJSON());
        saves.push(settings.theme);
      }
      return json(settings);
    }
    if (p === "/api/library") return json({
      dir: "/test/library", agents: [{ id: "codex", name: "Codex" }],
      instructions: { agents: [], sets: [] }, servers: [], foundServers: [], projects: [], foundSkills: [], skills: [], problems: [],
    });
    if (p === "/api/providers") return json({ providers: [], presets: [], excluded: [], gateway: { running: true, window: true } });
    if (p === "/api/groups") return json({ groups: [], models: [], pools: [] });
    if (p === "/api/plugins") return json({ plugins: [] });
    if (p === "/api/usage/quotas") return json([]);
    if (p.startsWith("/api/")) return json({});
    return route.fulfill({ path: path.join(assets, p === "/" ? "index.html" : p) });
  };
}

// The Library and Settings can redraw the whole strip after a pick.
// Measure the new thumb against its actual button, not a cached position.
async function settled(page, strip, pick) {
  await page.waitForFunction(([strip, pick]) => {
    const box = document.querySelector(strip);
    const target = box?.querySelector(pick + ".on"), thumb = box?.querySelector(":scope > .thumb");
    if (!target?.offsetWidth || !thumb?.offsetWidth) return false;
    const t = thumb.getBoundingClientRect(), b = target.getBoundingClientRect();
    return Math.max(Math.abs(t.left - b.left), Math.abs(t.width - b.width), Math.abs(t.top - b.top), Math.abs(t.height - b.height)) < 1.5 &&
      !thumb.getAnimations().some((a) => a.playState === "running");
  }, [strip, pick]);
}

// If a tap ends before the first import resolves, moving the mouse with
// no button held must not take the thumb along with it.
async function coldTap(page) {
  await settled(page, "#nav", '[data-view="library"]');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route("**/liquid.js*", async (route) => {
    await gate;
    await route.fallback();
  }, { times: 1 });
  const current = page.locator('#nav [data-view="library"]');
  await current.click();
  release();
  await page.evaluate(async () => { await import("/liquid.js"); });
  const next = await page.locator('#nav [data-view="providers"]').boundingBox();
  await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2, { steps: 6 });
  const x = (await page.locator("#nav > .thumb").boundingBox()).x;
  assert.ok(Math.abs(x - (await current.boundingBox()).x) < 1.5, "an old press must not drag on hover");
}

async function drag(page, strip, from, to, { cancel = false, saves = [], releaseImport } = {}) {
  await settled(page, strip, from);
  const box = page.locator(strip);
  const start = box.locator(from), end = box.locator(to);
  const a = await start.boundingBox(), b = await end.boundingBox();
  const x = a.x + a.width / 2, y = a.y + a.height / 2, dx = b.x + b.width / 2 - x;
  await page.evaluate((strip) => { window.stripPicks = { strip, ids: [], scales: [] }; }, strip);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 5 });
  releaseImport?.();
  // A new document (including Settings) loads the drag handler on demand.
  await page.evaluate(async () => { await import("/liquid.js"); });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const thumb = await box.locator(":scope > .thumb").boundingBox();
  const progress = (thumb.x + thumb.width / 2 - x) / dx;
  assert.ok(progress > 0.2 && progress < 0.8, strip + " thumb must follow the held pointer, got " + progress);
  const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  assert.equal(thumb.height < a.height - 0.25, !reduced, "only motion-enabled drags stretch the glass");
  // Release inside the target but off its centre: the glass must snap to it.
  await page.mouse.move(x + dx - Math.sign(dx) * b.width / 5, b.y + b.height / 2, { steps: 5 });
  assert.ok(await start.evaluate((e) => e.classList.contains("on")), strip + " switched before release");
  assert.deepEqual(saves, [], "a preview cannot write settings");
  assert.deepEqual(await page.evaluate(() => window.stripPicks.ids), []);
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(450); // include the spring's return and a compatibility click
  await settled(page, strip, cancel ? from : to);
  if (strip === "#nav") {
    const scales = await page.evaluate(() => window.stripPicks.scales);
    if (reduced) assert.deepEqual(scales, [], "no bounce with reduced motion");
    else assert.ok(Math.min(...scales) < 1 && Math.max(...scales) > 1, "the stretched thumb springs back");
  }
  if (cancel) {
    assert.deepEqual(await page.evaluate(() => window.stripPicks.ids), [], "escape cancels the drag");
    await end.click();
    await settled(page, strip, to);
  }
  const id = await end.evaluate((e) => e.dataset.view || e.dataset.seg);
  assert.deepEqual(await page.evaluate(() => window.stripPicks.ids), [id], "exactly one activation");
}

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  for (const [lang, motion] of [["zh", "no-preference"], ["en", "reduce"]]) {
    test(`${engine} ${lang}, motion ${motion}: a segmented control commits on release`, async (t) => {
      const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
      t.after(() => browser.close());
      const errors = [], saves = [];
      const page = await browser.newPage({ viewport: { width: 659, height: 830 }, reducedMotion: motion });
      page.setDefaultTimeout(10000);
      page.setDefaultNavigationTimeout(60000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript(() => {
        // Read the release animation even if the machine drops a frame.
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
          const animation = animate.apply(this, args);
          const picks = window.stripPicks;
          if (picks?.strip === "#nav" && this.matches("#nav > .thumb")) {
            for (const frame of animation.effect.getKeyframes()) {
              if (frame.transform) picks.scales.push(new DOMMatrixReadOnly(frame.transform).a);
            }
          }
          return animation;
        };
        document.addEventListener("click", (e) => {
          const picks = window.stripPicks;
          const b = picks && e.target.closest(picks.strip + " > button");
          if (b) picks.ids.push(b.dataset.view || b.dataset.seg);
        }, true);
      });
      await page.route("**/*", serve(lang, saves));
      await page.goto("http://magpie.test/?view=library");
      if (lang === "zh") await coldTap(page);
      // Finish the first import while the pointer is held still halfway.
      let releaseImport;
      if (lang === "en") {
        const gate = new Promise(resolve => { releaseImport = resolve; });
        await page.route("**/liquid.js*", async route => {
          await gate;
          await route.fallback();
        }, { times: 1 });
      }
      await drag(page, "#view-library .lib-tabs", '[data-seg="instructions"]', '[data-seg="mcp"]', { releaseImport });
      assert.equal(await page.evaluate(() => localStorage.getItem("magpie.libTab")), "mcp");
      await drag(page, "#nav", '[data-view="library"]', '[data-view="providers"]');
      await page.locator("#view-providers").waitFor();
      await drag(page, "#nav", '[data-view="providers"]', '[data-view="library"]', { cancel: true });
      await page.locator("#view-library").waitFor();

      await watchSettingsReads(page);
      await page.goto("http://magpie.test/?view=settings&tab=general");
      await settingsDrawn(page);
      await drag(page, "#themeSegs .segs", '[data-seg="light"]', '[data-seg="dark"]', { saves });
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark" && !prefsQueued);
      assert.deepEqual(saves, ["dark"]);
      assert.deepEqual(errors, []);
    });
  }
}
