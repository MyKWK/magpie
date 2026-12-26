// Preview the continuous pointer position, but announce and commit only
// the discrete level. The wallpaper control uses the same input path.
function bindStops(track, rail, last, show, commit) {
  let start, id;
  track.onpointermove = e => {
    if (e.pointerId !== id) return;
    const r = rail.getBoundingClientRect();
    const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    track.style.setProperty("--hand", p);
    show(Math.round(p * last));
  };
  track.onpointerdown = e => {
    if (e.button || !e.isPrimary || id != null) return;
    start = Math.round(track.style.getPropertyValue("--p") * last);
    track.setPointerCapture(id = e.pointerId);
    track.classList.add("drag");
    track.onpointermove(e);
  };
  track.onpointerup = track.onlostpointercapture = track.onpointercancel = e => {
    if (e.pointerId !== id) return;
    id = null;
    track.classList.remove("drag");
    if (e.type !== "pointerup") show(start);
    commit();
  };
}

// Load drag handling only when a sliding control is reached. A tap still
// belongs to its button, even while this module is on its way.
let grip, latest;
addEventListener("pointermove", e => {
  if (grip?.pointerId === e.pointerId) latest = e;
}, true);
// A button losing focus as its neighbour is pressed is not a window blur.
for (const type of ["pointerup", "pointercancel", "blur"])
  addEventListener(type, () => { grip = latest = null; }, type !== "blur");
for (const type of ["pointerover", "pointerdown"]) addEventListener(type, e => {
  const b = e.target.closest?.("button.on");
  if (!b || !e.isPrimary) return;
  if (type === "pointerdown") grip = e, latest = null;
  import("./liquid.js").then(m => { if (grip === e) m.press(e, b, latest), grip = latest = null; }, () => {});
}, true);
