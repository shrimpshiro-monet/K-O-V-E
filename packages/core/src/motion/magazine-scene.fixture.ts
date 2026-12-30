/** Hand-authored 3s magazine scene: the ceiling test for compiler + renderer, no AI involved. */
import { analyzeReferenceDesign } from "../mirror/analyze-reference-design";
import type { LayeredEditDNA, LayerKeyframe, LayerTransform, StyleLayer } from "../mirror/layered-editdna";

const W = 1080, H = 1920, END = 90;
const k = (frame: number, transform: Partial<LayerTransform>): LayerKeyframe => ({ frame, easing: "ease-out", transform });
const color = (contrast: number, saturation: number) =>
  ({ id: "grade", type: "color-adjust", name: "Grade", enabled: true, brightness: 1, contrast, saturation, hue: 0 }) as const;
const shadow = { id: "shadow", type: "drop-shadow", name: "Shadow", enabled: true, color: "#000000", opacity: 0.45, blur: 36, offsetX: 14, offsetY: 24 } as const;

type Extra = Partial<StyleLayer> & { at?: Partial<LayerTransform>; keys?: LayerKeyframe[] };
function layer(id: string, kind: StyleLayer["kind"], zIndex: number, { at, keys = [], ...rest }: Extra): StyleLayer {
  return {
    id, kind, zIndex, startFrame: 0, endFrame: END,
    transform: { base: { x: 0.5, y: 0.5, scaleX: 1, scaleY: 1, rotationDegrees: 0, opacity: 1, anchorX: 0.5, anchorY: 0.5, ...at }, keyframes: keys },
    ...rest,
  };
}
const rect = (id: string, z: number, w: number, h: number, fillColor: string, extra: Extra = {}) =>
  layer(id, "shape", z, { shapeStyle: { shapeType: "rectangle", widthRatio: w, heightRatio: h, fillColor }, ...extra });
const text = (id: string, z: number, textContent: string, size: number, fill: string, extra: Extra) =>
  layer(id, "text", z, { textContent, textStyle: { fontFamily: "Anton", fontSizeRatio: size / H, fontWeight: 400, color: fill }, ...extra });
const image = (id: string, z: number, w: number, h: number, extra: Extra) =>
  layer(id, "still", z, { box: { widthRatio: w / W, heightRatio: h / H }, ...extra });

// Array order is the stacking order.
const stack: StyleLayer[] = [
  rect("paper", 0, 1, 1, "#e8e0cf"),
  ...[0.2, 0.4, 0.6, 0.8].map((x, i) => rect(`rule-v${i}`, 1, 2 / W, 1, "#bcb29c", { at: { x } })),
  ...[0.25, 0.5, 0.75].map((y, i) => rect(`rule-h${i}`, 1, 1, 2 / H, "#bcb29c", { at: { y } })),
  image("backplate", 2, 900, 1160, {
    at: { x: 0.5, y: 0.53, rotationDegrees: -3 }, motion: { effects: [color(1.15, 0.15), shadow], motionBlur: true },
    keys: [k(0, { x: -0.55, rotationDegrees: -12 }), k(12, { x: 0.52, rotationDegrees: -2 }), k(17, { x: 0.5, rotationDegrees: -3 }), k(89, { x: 0.47 })],
  }),
  rect("red-block", 3, 0.62, 0.2, "#d9261c", {
    startFrame: 8, at: { x: 0.66, y: 0.2, rotationDegrees: 4 }, motion: { motionBlur: true },
    keys: [k(8, { x: 1.4 }), k(17, { x: 0.64 }), k(21, { x: 0.66 })],
  }),
  text("headline", 4, "RELENTLESS", 236, "#151412", {
    startFrame: 14, at: { y: 0.225 }, motion: { motionBlur: true },
    keys: [k(14, { scaleX: 2.6, scaleY: 2.6, opacity: 0 }), k(20, { scaleX: 0.94, scaleY: 0.94, opacity: 1 }), k(24, { scaleX: 1, scaleY: 1 }), k(89, { scaleX: 1.05, scaleY: 1.05 })],
  }),
  image("subject", 5, 940, 1500, {
    startFrame: 6, at: { x: 0.5, y: 0.62 }, motion: { effects: [shadow] },
    keys: [k(6, { y: 1.45 }), k(22, { y: 0.605 }), k(27, { y: 0.62 }), k(89, { y: 0.6, scaleX: 1.06, scaleY: 1.06 })],
  }),
  rect("strip-wipe", 6, 0.86, 0.11, "#ffffff", { startFrame: 30, at: { y: 0.79 }, keys: [k(30, { x: -0.5 }), k(40, { x: 0.5 })] }),
  rect("strip", 7, 0.86, 0.11, "#151412", { startFrame: 30, at: { y: 0.79, rotationDegrees: 0 }, mask: { kind: "alpha-matte", sourceLayerId: "strip-wipe" } }),
  text("subhead", 8, "NO OFF SEASON", 132, "#f3ecdb", {
    startFrame: 36, at: { y: 0.79 },
    motion: { textAnimators: [{
      id: "rise", name: "Rise", enabled: true,
      selector: { basedOn: "characters", start: 0, end: 1, offset: 0 },
      timing: { startTime: 0, duration: 0.3, stagger: 0.035, direction: "forward", easing: "ease-out" },
      properties: { position: { x: 0, y: 90 }, scale: { x: 1, y: 1 }, rotation: 0, opacity: 0 },
    }] },
  }),
  image("inset", 9, 330, 400, {
    startFrame: 46, at: { x: 0.78, y: 0.43, rotationDegrees: 7 }, motion: { effects: [color(1.3, 0), shadow] },
    keys: [k(46, { scaleX: 0.05, scaleY: 0.05, rotationDegrees: -20 }), k(55, { scaleX: 1.12, scaleY: 1.12, rotationDegrees: 10 }), k(60, { scaleX: 1, scaleY: 1, rotationDegrees: 7 })],
  }),
  rect("tape", 10, 0.18, 0.026, "#e5c44a", { startFrame: 55, at: { x: 0.76, y: 0.33, rotationDegrees: -9, opacity: 0.9 } }),
  text("folio", 11, "ISSUE 07  /  MATCHDAY", 46, "#151412", { at: { y: 0.055 } }),
  layer("grain", "adjustment", 12, { motion: { effects: [{ id: "n", type: "noise", name: "Grain", enabled: true, amount: 0.09, seed: 7 }] } }),
];
const layers = stack.map((l, zIndex) => ({ ...l, zIndex }));

export function magazineScene(): LayeredEditDNA {
  const base = analyzeReferenceDesign({ descriptions: [], duration: END / 30, fps: { num: 30, den: 1 }, aspectRatio: { width: W, height: H } });
  const images = layers.filter((l) => l.kind === "still");
  return {
    ...base,
    scenes: [{
      id: "magazine", revision: 1, startFrame: 0, endFrame: END, layers,
      slots: images.map((l) => ({ id: l.id, layerId: l.id, role: l.id === "subject" ? "cutout" : "background", startFrame: l.startFrame, endFrame: END })),
    }],
  };
}
