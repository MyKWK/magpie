// Only the indicator follows the pointer. In particular, moving over a
// setting must not run its save, and leaving a draft still needs consent.
let active;

export function press(e, button, latest) {
  if (active || !e.isPrimary || e.button || e.ctrlKey || button.disabled || !button.isConnected) return;
  const box = button.parentElement;
  if (!box.matches(".segs, .top .seg, .ptabs, .set-tabs, .rt-flow-tabs")) return;
  const th = box.querySelector(":scope > .thumb");
  if (!th?.offsetWidth || box.classList.contains("sorting") || button.hasAttribute("data-plugin-page")) return;
  const start = thumbTo(box, button);
  if (!start) return;
  const id = e.pointerId, x0 = e.clientX, y0 = e.clientY;
  const rect = box.getBoundingClientRect();
  const scale = rect.width / box.offsetWidth || 1, width = box.scrollWidth;
  const choices = [...box.children].filter(b => b.matches("button") && b.offsetWidth).map(b => ({
    b, r: b.getBoundingClientRect(), to: thumbTo(box, b),
  }));
  if (choices.length < 2) return;
  const reduced = calm();
  let dragging = false, current, pick, stretch = 1, prev = x0, time = e.timeStamp;
  active = box;

  function move(ev) {
    if (ev.pointerId !== id) return;
    if (!box.isConnected || th.parentElement !== box || !button.classList.contains("on")) return cancel();
    const x = ev.clientX, y = ev.clientY;
    if (!dragging) {
      if (Math.hypot(x - x0, y - y0) < 4 * scale) return;
      if (!start.h && Math.abs(y - y0) > Math.abs(x - x0)) return cancel();
      try { box.setPointerCapture(id); } catch { return cancel(); }
      dragging = true;
      // A drag is no longer the tap app.js would replay after a redraw.
      segsPress = null;
      box.classList.add("liquid-dragging");
      for (const a of th.getAnimations()) if (a.id === "thumb") a.cancel();
    }
    // Measure once, in viewport coordinates, including wrapped rows. Track
    // the original grip, and interpolate width between neighbouring stops.
    let best = Infinity;
    for (const c of choices) {
      const r = c.r;
      const d = Math.hypot(Math.max(r.left - x, x - r.right, 0), Math.max(r.top - y, y - r.bottom, 0));
      if (d < best) { best = d; pick = c; }
    }
    const offset = (x - x0) / scale;
    const center = start.x + start.w / 2 + offset;
    let left, right;
    for (const { to } of choices) {
      if (to.y !== pick.to.y) continue;
      const mid = to.x + to.w / 2;
      if (mid <= center) left = to;
      else if (!right) right = to;
    }
    const a = left || right, b = right || left;
    const span = b.x - a.x + (b.w - a.w) / 2;
    const w = span ? a.w + (b.w - a.w) * (center - a.x - a.w / 2) / span : a.w;
    const limit = Math.max(0, width - w);
    const raw = center - w / 2, clamped = Math.max(0, Math.min(limit, raw));
    const elastic = reduced ? 0 : 6 * Math.tanh((raw - clamped) / 27);
    current = { ...pick.to, x: clamped + elastic, w };
    if (!reduced) {
      const speed = Math.abs(x - prev) / Math.max(8, ev.timeStamp - time);
      stretch = 1.04 + Math.min(.12, speed * .06);
    }
    prev = x;
    time = ev.timeStamp;
    Object.assign(th.style, frame(current, stretch));
    if (best > 16 * scale || y < rect.top - 5 || y > rect.bottom + 5 ||
        pick.b.matches(":disabled, [aria-disabled=true]")) pick = null;
  }

  function frame(p, k) {
    const f = thumbAt(p);
    if (p.h) f.height = p.h + "px";
    if (k !== 1) f.transform += ` scale(${k}, ${1 - (k - 1) * .55})`;
    return f;
  }
  function settle() {
    // The old click handler may have moved the thumb into a replacement
    // control, changed the page, or kept the old selection (a dialog).
    const strip = th.parentElement;
    if (!th.isConnected || !strip) return;
    const on = strip.querySelector(":scope > .on");
    const end = on && thumbTo(strip, on);
    if (!end) return;
    thumbPut(th, end);
    if (reduced) return;
    th.animate([frame(current, stretch), { ...frame(end, .96), offset: .66 },
      { ...frame(end, 1.014), offset: .85 }, frame(end, 1)],
      { id: "thumb", duration: 300, easing: "cubic-bezier(.22,.68,.34,1)" });
  }
  function finish(commit) {
    if (active !== box) return;
    active = null;
    for (const [type, fn] of listeners) removeEventListener(type, fn, true);
    if (!dragging) return;
    if (box.hasPointerCapture(id)) box.releasePointerCapture(id);
    box.classList.remove("liquid-dragging");
    // Captured pointerup can synthesize a click even after a cancelled drag.
    // Leave trusted keyboard clicks and the next pointer sequence alone.
    const block = click => {
      if (click.detail && box.contains(click.target)) {
        click.preventDefault();
        click.stopImmediatePropagation();
      }
      clear();
    };
    const clear = () => {
      removeEventListener("click", block, true);
      removeEventListener("pointerdown", clear, true);
      clearTimeout(timer);
    };
    const timer = setTimeout(clear, 600);
    if (commit && pick && pick.b !== button && pick.b.isConnected && button.classList.contains("on")) pick.b.click();
    addEventListener("click", block, true);
    addEventListener("pointerdown", clear, true);
    queueMicrotask(settle);
  }
  function cancel() { finish(false); }
  function up(ev) {
    if (ev.pointerId !== id) return;
    if (dragging) move(ev);
    finish(true);
  }
  function lost(ev) {
    // Transferring implicit touch capture from the button to its strip
    // emits lostpointercapture on the button, too.
    if (ev.pointerId === id && (ev.type === "pointercancel" || ev.target === box)) cancel();
  }
  function key(ev) {
    if (ev.key !== "Escape" || !dragging) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cancel();
  }
  const listeners = [["pointermove", move], ["pointerup", up], ["pointercancel", lost],
    ["lostpointercapture", lost], ["keydown", key], ["resize", cancel], ["blur", ev => { if (ev.target === window) cancel(); }],
    ["scroll", ev => { if (ev.target === box || ev.target.contains?.(box)) cancel(); }]];
  for (const [type, fn] of listeners) addEventListener(type, fn, true);
  if (latest) move(latest);
}
