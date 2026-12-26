// The rule canvas projects the live editor. Compare the actual save request
// from each view, including model fallbacks and a paused member.
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { chromium, webkit } = require("playwright");

const assets = path.resolve(__dirname, "../assets");
const members = ["p/large", "p/fast", "p/small"];
const models = members.map((id) => ({ id, name: id.slice(2), providerName: "P", icon: "generic", ready: true }));
const rules = [
  { tokens: 128000, use: members[0], more: [members[1]] },
  { intent: "review", use: members[1] },
  { pause: true, agents: ["codex"], use: members[2] },
];
const group = {
  id: "work", name: "Work", members, rules, routing: "order", ready: true, classifier: members[2],
  memberInfo: members.map((id) => ({ id, ready: true })),
};

function serve(settings, saves, initial = group) {
  return async (r) => {
    const u = new URL(r.request().url());
    const k = u.pathname;
    const json = (data) => r.fulfill({ json: data });
    if (k === "/boot.js") return r.fulfill({ contentType: "text/javascript", body: "window.bootPrefs=" + JSON.stringify({ ...settings, web: true }) });
    if (k === "/wails/runtime.js") return r.fulfill({ contentType: "text/javascript", body: "export const Window = {};" });
    if (k === "/api/state") return json({ agents: [{ id: "codex", name: "Codex", path: "/test/codex", fields: [] }], profiles: [], settings });
    if (k === "/api/gateway/trace") {
      if (u.searchParams.has("wait")) return;
      return json({ mine: true, now: new Date().toISOString(), seq: 1, totals: { requests: 0, rerouted: 0, errors: 0 }, routes: [] });
    }
    if (k === "/api/gateway/history") return json({ cut: false, days: [], routes: [] });
    if (k === "/api/groups/save") saves.push(r.request().postDataJSON());
    if (k === "/api/groups" || k === "/api/groups/save") return json({ models, pools: [], groups: [initial] });
    if (k === "/api/providers") return json({ providers: [], presets: [], excluded: [], gateway: { running: true, window: true } });
    if (k === "/api/plugins") return json({ plugins: [] });
    if (k.startsWith("/api/")) return json({});
    return r.fulfill({ path: path.join(assets, k === "/" ? "index.html" : k) });
  };
}

for (const engine of (process.env.BROWSER ? [process.env.BROWSER] : ["chromium", "webkit"])) {
  test(`${engine}: inspecting a long manual group and starting an empty group leaves the saved order alone`, async (t) => {
    const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(60000);
    const saves = [], errors = [];
    const many = Array.from({ length: 16 }, (_, i) => ({ tokens: (i + 1) * 1000, use: members[i % members.length] }));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", serve({ lang: "en", theme: "light" }, saves, { ...group, routing: "manual", pick: members[1], rules: many }));
    await page.goto("http://magpie.test/?view=groups");
    await page.locator(".rt-flow-entry").click();
    const ed = page.locator(".rt-gedit");
    const board = ed.locator(".rt-flow-board");
    await board.locator(".rt-flow-guide").waitFor();
    assert.match(await board.innerText(), /rules wait/);
    const last = board.locator(".rt-flow-path:not(.rt-flow-default)").last();
    await last.click();
    const active = ed.locator(".rt-flow-choice.on");
    assert.match(await active.innerText(), /16,000/);
    assert.ok(await active.evaluate((row) => {
      const r = row.getBoundingClientRect(), list = row.parentElement.getBoundingClientRect();
      return r.top >= list.top && r.bottom <= list.bottom + 1;
    }), "the chosen rule is visible even below the first screen");
    await ed.locator(".bar > button.text:not(.primary, .danger)").click();
    await ed.waitFor({ state: "detached" });
    await page.locator(".rt-gnew").click();
    await ed.locator(".rt-flow-open").click();
    assert.ok(await board.locator(".rt-flow-default").isVisible());
    assert.equal(await board.locator(".rt-flow-path").count(), 1);
    await ed.locator(".bar button.primary").click();
    await ed.locator(".rt-gnote-in").waitFor();
    assert.equal(await ed.getAttribute("data-workflow"), "members");
    assert.deepEqual(saves, []);
    assert.deepEqual(errors, []);
  });

  for (const [lang, theme, width] of [["zh", "light", 1280], ["en", "dark", 420]]) {
    test(`${engine} ${lang} ${width}: one routing draft across canvas, inspector and full form`, async (t) => {
      const browser = await (engine === "webkit" ? webkit.launch() : chromium.launch({ channel: "chromium" }));
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 856 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(8000);
      page.setDefaultNavigationTimeout(60000);
      const errors = [], saves = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", serve({ lang, theme }, saves));
      await page.goto("http://magpie.test/?view=groups");
      const ed = page.locator(".rt-gedit");
      const paths = ed.locator(".rt-flow-paths .rt-flow-path");
      const tabs = ed.locator(".rt-flow-tabs button");
      const save = async () => {
        await ed.locator(".bar button.primary").click();
        await ed.waitFor({ state: "detached" });
      };

      await page.locator(".rt-group .main").click();
      await ed.locator(".rt-gnote-in").fill("keep me");
      await save();
      assert.equal(saves.length, 1);
      await page.locator(".rt-group .rt-flow-entry").click();
      await paths.first().waitFor();
      assert.equal(await paths.count(), rules.length + 1);
      assert.match(await paths.first().innerText(), /large/);
      assert.equal(await ed.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true);
      // Scrubbing the canvas selector must leave the draft untouched.
      await tabs.first().hover();
      const target = await tabs.nth(1).boundingBox();
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 10 });
      assert.equal(await ed.getAttribute("data-workflow"), "map");
      await page.mouse.up();
      await ed.locator(".rt-gnote-in").waitFor();
      assert.equal(await ed.getAttribute("data-workflow"), "members");
      assert.equal(saves.length, 1);
      await ed.locator(".rt-gnote-in").fill("keep me");
      await tabs.nth(2).click();
      assert.ok(await ed.locator(".rt-gadv[open]").isVisible());
      await tabs.first().click();
      await paths.nth(1).click();
      assert.equal(await ed.locator(".rt-rule:visible").count(), 1);
      const handles = ed.locator(".rt-flow-order .rt-rhandle");
      if (width > 900) {
        const from = await handles.first().boundingBox();
        const to = await handles.nth(1).boundingBox();
        await page.mouse.move(from.x + 10, from.y + 10);
        await page.mouse.down();
        await page.mouse.move(to.x + 10, to.y + 16, { steps: 8 });
        await page.mouse.up();
        assert.match(await ed.locator(".rt-flow-choice.on").first().innerText(), /review/);
        assert.match(await ed.locator(".rt-flow-choice").first().innerText(), /review/);
        await handles.first().press("Alt+ArrowDown");
      }
      await handles.nth(1).press("Alt+ArrowUp");
      assert.match(await ed.locator(".rt-flow-choice").first().innerText(), /review/);
      assert.ok(await handles.first().evaluate((b) => b === document.activeElement));
      await ed.locator(".rt-flow-open").click();
      assert.equal(await ed.locator(".rt-rule .rt-rhandle:visible").count(), rules.length);
      assert.equal(await ed.locator(".rt-gnote-in").inputValue(), "keep me");
      await ed.locator(".rt-flow-open").click();
      assert.match(await paths.first().innerText(), /review/);
      await save();
      const [first, second] = saves;
      assert.equal(saves.length, 2);
      assert.deepEqual(second, { ...first, rules: [first.rules[1], first.rules[0], first.rules[2]] });

      await page.locator(".rt-group .rt-flow-entry").click();
      await ed.locator(".rt-rules .rt-gadd").click();
      await ed.locator(".rt-flow-choice").nth(3).waitFor();
      await tabs.nth(1).click();
      await ed.locator(".bar button.primary").click();
      await ed.locator(".rt-rule.rt-flow-current:visible").waitFor();
      assert.equal(saves.length, 2, "a conditionless rule is still refused");
      await ed.locator(".bar > button.text:not(.primary, .danger)").click();
      await page.locator("dialog.action-confirm[open] button").last().click();
      await ed.waitFor({ state: "detached" });
      await page.locator(".rt-group .rt-flow-entry").click();
      await paths.first().waitFor();
      assert.equal(await paths.count(), rules.length + 1, "cancel discarded the added rule");
      assert.equal(saves.length, 2);
      assert.deepEqual(errors, []);
    });
  }
}
