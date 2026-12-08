// Draws a drawing list on a canvas.
import * as g from "./core.js";

// Caches are keyed on the drawing operation, not its geometry: paths are
// edited in place, and operations are rebuilt whenever that happens.
const paths = new WeakMap();
function path2d(op) {
  let p = paths.get(op);
  if (!p) paths.set(op, (p = new Path2D(g.toD(op.subs, 4))));
  return p;
}
const boxes = new WeakMap();
const boxOf = (op) => {
  let b = boxes.get(op);
  if (!b) boxes.set(op, (b = g.boundsOf(op.subs)));
  return b;
};

export const rgba = (color, a = 1) => `rgba(${parseInt(color.slice(1, 3), 16)},${parseInt(color.slice(3, 5), 16)},${parseInt(color.slice(5, 7), 16)},${a})`;

export function fillStyle(ctx, paint) {
  if (paint.type === "solid") return rgba(paint.color, paint.a);
  const dx = paint.x2 - paint.x1, dy = paint.y2 - paint.y1;
  const grad = paint.type === "linear"
    ? ctx.createLinearGradient(paint.x1, paint.y1, paint.x2, paint.y2)
    : ctx.createRadialGradient(paint.x1, paint.y1, 0, paint.x1, paint.y1, Math.max(0.001, Math.hypot(dx, dy)));
  for (const s of paint.stops) grad.addColorStop(Math.max(0, Math.min(1, s.o)), rgba(s.color, s.a ?? 1));
  return grad;
}

const spare = [];
const take = (w, h) => {
  const c = spare.pop() || document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
};

const composite = (blend) => (!blend || blend === "normal" ? "source-over" : blend);

function effectFilter(effects, k) {
  return effects.map((e) => {
    if (e.type === "blur") return `blur(${e.radius * k}px)`;
    if (e.type === "glow") return `drop-shadow(0 0 ${e.blur * k}px ${rgba(e.color, e.a)}) drop-shadow(0 0 ${e.blur * k}px ${rgba(e.color, e.a)})`;
    return `drop-shadow(${e.x * k}px ${e.y * k}px ${e.blur * k}px ${rgba(e.color, e.a)})`;
  }).join(" ");
}

// view: {images(node) → drawable, k: device pixels per unit, visible: box,
// outline: draw hairlines only}
export function draw(ctx, ops, view) {
  for (const op of ops) {
    if (op.t === "group") {
      const layered = (op.alpha ?? 1) < 1 || op.blend || op.effects;
      let target = ctx;
      if (layered) {
        const c = take(ctx.canvas.width, ctx.canvas.height);
        target = c.getContext("2d");
        target.setTransform(ctx.getTransform());
      }
      target.save();
      for (const clip of op.clip || []) target.clip(path2d(clip), clip.rule);
      draw(target, op.ops, view);
      target.restore();
      if (layered) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha *= op.alpha ?? 1;
        ctx.globalCompositeOperation = composite(op.blend);
        if (op.effects) ctx.filter = effectFilter(op.effects, view.k);
        ctx.drawImage(target.canvas, 0, 0);
        ctx.restore();
        spare.push(target.canvas);
      }
      continue;
    }
    if (op.t === "image") {
      const image = view.images(op.node);
      ctx.save();
      ctx.transform(...op.m);
      ctx.globalAlpha *= op.alpha;
      if (image) ctx.drawImage(image, 0, 0, op.node.w, op.node.h);
      else { ctx.fillStyle = "rgba(128,128,128,.25)"; ctx.fillRect(0, 0, op.node.w, op.node.h); }
      ctx.restore();
      continue;
    }
    if (view.visible) {
      const b = boxOf(op), pad = op.t === "stroke" ? op.width * 5 : 0;
      if (b[0] - pad > view.visible[2] || b[2] + pad < view.visible[0] || b[1] - pad > view.visible[3] || b[3] + pad < view.visible[1]) continue;
    }
    ctx.save();
    ctx.globalAlpha *= op.alpha ?? 1;
    ctx.globalCompositeOperation = composite(op.blend);
    if (op.t === "fill") {
      ctx.fillStyle = fillStyle(ctx, op.paint);
      ctx.fill(path2d(op), op.rule);
    } else {
      ctx.strokeStyle = fillStyle(ctx, op.paint);
      ctx.lineWidth = op.width;
      ctx.lineCap = op.cap;
      ctx.lineJoin = op.join;
      ctx.miterLimit = op.miter;
      if (op.dash.length) ctx.setLineDash(op.dash);
      ctx.stroke(path2d(op));
    }
    ctx.restore();
  }
}
