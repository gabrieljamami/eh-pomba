// Builds the game sprite strips for every character in roles.characters (GDD §10.3) and every
// NPC in roles.npcs (characters that only appear in scenes, e.g. Japinha in the easter egg,
// GDD §8.6; their art is in "NPCs/<name>/"), the PWA icons and the sky background
// (background.sky, from background.skySource, GDD §10.1).
// Run with `npm run sprites` (needs the `sharp` dev dependency).
//
// The source art is pixel art scaled up (~4.7 source px per art pixel on the moves sheets, 16 on
// normal.png, ~3.4 on Bia's crash sheet, ~4.7 × 3.3 on Biel's). For each sheet the script:
//   1. JPEG sheets (Bia's earlier art): flood-fills near-white from the edge of each pose box only (white inside her
//      outline stays), making it transparent. All poses: alpha thresholded at 128.
//   2. Gives each opaque blob to the pose box holding most of it, so where boxes overlap (a hand or a
//      flying briefcase reaching into the next pose) no pose picks up a neighbour's pixels.
//   3. Detects the art-pixel grid (period and origin per axis) from where colours change.
//   4. Samples one texel per art pixel (the most common colour of each cell's inner half), so
//      nothing is merged or invented.
//   5. Anchors move poses bottom-centre in 64 × 64 frames (one texel = one lp in game, ~53 lp
//      tall) and crash poses bottom-centre in frames of their own size (their texels are drawn at
//      the grid ratio to the moves sheet, lpPerTexelX/Y, so they match the moves on screen; a
//      crash sheet that draws the character at another scale sets `artScale` in assets.json).
//   6. Writes strips to "<the art's folder>/game/" and registers them in assets.json under
//      mainCharacters.<name>.sprites (NPCs: npcs.<name>.sprites): idle, doubleJump, jump, fall, crash.
// Rerunning the script overwrites hand edits to these PNGs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = path.join(root, 'assets');
const indexPath = path.join(assetsDir, 'assets.json');
const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));

const FRAME = 64; // move frame size (texels = lp)
const WHITE = 245; // flood-fill threshold for a JPEG sheet's white background

async function loadRGBA(file) {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

/** Copies a box out of an image into its own RGBA buffer. */
function crop(img, b) {
  const out = Buffer.alloc(b.w * b.h * 4);
  for (let y = 0; y < b.h; y++) {
    img.data.copy(out, y * b.w * 4, ((b.y + y) * img.w + b.x) * 4, ((b.y + y) * img.w + b.x + b.w) * 4);
  }
  return { data: out, w: b.w, h: b.h };
}

/** Makes near-white pixels connected to the border transparent (4-connected flood fill). */
function cutWhite(img) {
  const { data, w, h } = img;
  const seen = new Uint8Array(w * h);
  const stack = [];
  const isWhite = (i) => data[i * 4] >= WHITE && data[i * 4 + 1] >= WHITE && data[i * 4 + 2] >= WHITE;
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const i = stack.pop();
    if (seen[i] || !isWhite(i)) continue;
    seen[i] = 1;
    data[i * 4 + 3] = 0;
    const x = i % w;
    const y = (i / w) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - w);
    if (y < h - 1) stack.push(i + w);
  }
  // Soften the JPEG fringe: near-white pixels touching transparency go too.
  for (let pass = 0; pass < 2; pass++) {
    const clear = [];
    for (let i = 0; i < w * h; i++) {
      if (data[i * 4 + 3] === 0) continue;
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      if (r < 225 || g < 225 || b < 225) continue;
      const x = i % w, y = (i / w) | 0;
      const nb = [x > 0 && i - 1, x < w - 1 && i + 1, y > 0 && i - w, y < h - 1 && i + w];
      if (nb.some((n) => n !== false && data[n * 4 + 3] === 0)) clear.push(i);
    }
    for (const i of clear) data[i * 4 + 3] = 0;
  }
  return img;
}

function threshold(img) {
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] >= 128 ? 255 : 0;
  return img;
}

function bounds(img) {
  let x0 = img.w, y0 = img.h, x1 = -1, y1 = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.data[(y * img.w + x) * 4 + 3]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

// ---------------------------------------------------------------------------
// Native-grid ("hd") extraction
// ---------------------------------------------------------------------------

/** Colour-change counts along one axis, in absolute sheet coordinates, over all boxes. */
function transitions(img, boxes, axis) {
  const n = axis === 'x' ? img.w : img.h;
  const T = new Float64Array(n);
  const d = img.data;
  const at = (x, y) => (y * img.w + x) * 4;
  for (const b of boxes) {
    for (let y = b.y + (axis === 'y' ? 1 : 0); y < b.y + b.h; y++) {
      for (let x = b.x + (axis === 'x' ? 1 : 0); x < b.x + b.w; x++) {
        const i = at(x, y);
        const k = axis === 'x' ? at(x - 1, y) : at(x, y - 1);
        const diff = Math.abs(d[i] - d[k]) + Math.abs(d[i + 1] - d[k + 1]) + Math.abs(d[i + 2] - d[k + 2]) + Math.abs(d[i + 3] - d[k + 3]);
        if (diff > 60) T[axis === 'x' ? x : y]++;
      }
    }
  }
  return T;
}

/** Fourier magnitude and phase of the transition positions for each candidate period. */
function spectrum(T) {
  const out = [];
  for (let p = 2.5; p <= 24; p += 0.005) {
    let re = 0, im = 0, sum = 0;
    for (let x = 0; x < T.length; x++) {
      if (!T[x]) continue;
      const a = (2 * Math.PI * x) / p;
      re += T[x] * Math.cos(a);
      im += T[x] * Math.sin(a);
      sum += T[x];
    }
    out.push({ p, mag: sum ? Math.hypot(re, im) / sum : 0, phase: Math.atan2(im, re) });
  }
  return out;
}

/**
 * Finds the art-pixel grid on each axis: the largest strongly-scoring period (harmonics p/2, p/3
 * score as high as p) and its origin; cell boundaries sit at origin + k·p. The axes are measured
 * separately because some sheets have non-square art pixels (Biel's crash sheet is ~4.7 × 3.3).
 */
function axisGrid(T) {
  const sc = spectrum(T);
  const max = Math.max(...sc.map((s) => s.mag));
  let best = sc[0];
  for (const s of sc) if (s.mag >= 0.85 * max) best = s;
  return { p: best.p, origin: (((best.phase / (2 * Math.PI)) * best.p) % best.p + best.p) % best.p };
}

function sheetGrid(img, boxes) {
  return { x: axisGrid(transitions(img, boxes, 'x')), y: axisGrid(transitions(img, boxes, 'y')) };
}

/** Samples one pixel per art cell inside box: the most common colour of each cell's inner half. */
function sampleNative(img, box, g) {
  const kx0 = Math.floor((box.x - g.x.origin) / g.x.p);
  const kx1 = Math.ceil((box.x + box.w - g.x.origin) / g.x.p);
  const ky0 = Math.floor((box.y - g.y.origin) / g.y.p);
  const ky1 = Math.ceil((box.y + box.h - g.y.origin) / g.y.p);
  const w = kx1 - kx0;
  const h = ky1 - ky0;
  const out = { data: Buffer.alloc(w * h * 4), w, h };
  for (let ky = ky0; ky < ky1; ky++) {
    for (let kx = kx0; kx < kx1; kx++) {
      const cx0 = g.x.origin + kx * g.x.p;
      const cy0 = g.y.origin + ky * g.y.p;
      // Inner half of the cell avoids resampling blur at the edges.
      const xa = Math.max(box.x, Math.round(cx0 + g.x.p * 0.25));
      const xb = Math.min(box.x + box.w, Math.max(xa + 1, Math.round(cx0 + g.x.p * 0.75)));
      const ya = Math.max(box.y, Math.round(cy0 + g.y.p * 0.25));
      const yb = Math.min(box.y + box.h, Math.max(ya + 1, Math.round(cy0 + g.y.p * 0.75)));
      if (xa >= xb || ya >= yb) continue;
      const counts = new Map();
      let opaque = 0, total = 0;
      for (let y = ya; y < yb; y++) {
        for (let x = xa; x < xb; x++) {
          total++;
          const i = (y * img.w + x) * 4;
          if (img.data[i + 3] < 128) continue;
          opaque++;
          const key = ((img.data[i] >> 3) << 10) | ((img.data[i + 1] >> 3) << 5) | (img.data[i + 2] >> 3);
          const c = counts.get(key);
          if (c) { c.n++; c.r += img.data[i]; c.g += img.data[i + 1]; c.b += img.data[i + 2]; }
          else counts.set(key, { n: 1, r: img.data[i], g: img.data[i + 1], b: img.data[i + 2] });
        }
      }
      if (opaque * 2 <= total) continue;
      let best = null;
      for (const c of counts.values()) if (!best || c.n > best.n) best = c;
      const o = ((ky - ky0) * w + (kx - kx0)) * 4;
      out.data[o] = Math.round(best.r / best.n);
      out.data[o + 1] = Math.round(best.g / best.n);
      out.data[o + 2] = Math.round(best.b / best.n);
      out.data[o + 3] = 255;
    }
  }
  const b = bounds(out);
  return b ? crop(out, b) : out;
}

/**
 * One view of the sheet per box. Each 8-connected opaque blob (pixels inside the boxes only: Bia's
 * JPEG background outside them is still opaque) belongs to the box holding most of its pixels; a box whose area holds pixels of another box's blobs gets a copy of the sheet with
 * those cleared. Boxes that overlap nothing foreign share the sheet itself.
 */
function ownedViews(img, boxes) {
  const { data, w, h } = img;
  const label = new Int32Array(w * h).fill(-1);
  const inBox = (b, x, y) => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
  const solid = new Uint8Array(w * h);
  for (const b of boxes) {
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) solid[y * w + x] = data[(y * w + x) * 4 + 3] ? 1 : 0;
  }
  const owner = [];
  for (let i = 0; i < w * h; i++) {
    if (label[i] >= 0 || !solid[i]) continue;
    const id = owner.length;
    const count = new Array(boxes.length).fill(0);
    const stack = [i];
    label[i] = id;
    while (stack.length) {
      const j = stack.pop();
      const x = j % w, y = (j / w) | 0;
      boxes.forEach((b, k) => { if (inBox(b, x, y)) count[k]++; });
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const k = yy * w + xx;
          if (label[k] < 0 && solid[k]) { label[k] = id; stack.push(k); }
        }
      }
    }
    owner.push(count.indexOf(Math.max(...count)));
  }
  return boxes.map((b, k) => {
    let view = img;
    for (let y = b.y; y < b.y + b.h; y++) {
      for (let x = b.x; x < b.x + b.w; x++) {
        const i = y * w + x;
        if (label[i] < 0 || owner[label[i]] === k) continue;
        if (view === img) view = { data: Buffer.from(data), w, h };
        view.data[i * 4 + 3] = 0;
      }
    }
    return view;
  });
}

/** Prepares a sheet for native sampling: a JPEG's white background is cut per pose box first. */
function prepareSheet(img, boxes, jpeg) {
  if (!jpeg) return threshold(img);
  const copy = { data: Buffer.from(img.data), w: img.w, h: img.h };
  for (const b of boxes) {
    const p = cutWhite(crop(img, b));
    for (let y = 0; y < b.h; y++) p.data.copy(copy.data, ((b.y + y) * img.w + b.x) * 4, y * b.w * 4, (y + 1) * b.w * 4);
  }
  return threshold(copy);
}

/** Pastes poses bottom-centre into frames of one size (default: the largest pose + 2). */
function frames(poses, size) {
  const fw = size?.w ?? Math.max(...poses.map((p) => p.w)) + 2;
  const fh = size?.h ?? Math.max(...poses.map((p) => p.h)) + 2;
  return poses.map((p) => {
    if (p.w > fw || p.h + 1 > fh) throw new Error(`pose ${p.w}x${p.h} does not fit ${fw}x${fh}`);
    const out = { data: Buffer.alloc(fw * fh * 4), w: fw, h: fh };
    const dx = Math.floor((fw - p.w) / 2);
    const dy = fh - 1 - p.h; // one empty row under the feet
    for (let y = 0; y < p.h; y++) p.data.copy(out.data, ((y + dy) * fw + dx) * 4, y * p.w * 4, (y + 1) * p.w * 4);
    return out;
  });
}

async function writeStrip(list, file) {
  const { w, h } = list[0];
  const strip = Buffer.alloc(w * list.length * h * 4);
  list.forEach((f, k) => {
    for (let y = 0; y < h; y++) f.data.copy(strip, (y * w * list.length + k * w) * 4, y * w * 4, (y + 1) * w * 4);
  });
  await sharp(strip, { raw: { width: w * list.length, height: h, channels: 4 } }).png().toFile(file);
}

/** Native poses of one character: { idle normal pose, moves, crash, grids }. */
async function nativePoses(node) {
  const load = (e) => loadRGBA(path.join(assetsDir, e.path));
  const jpeg = (e) => /\.jpe?g$/i.test(e.path);
  const nb = node.normal.bounds ?? { x: 0, y: 0, w: node.normal.width, h: node.normal.height };
  const movesImg = prepareSheet(await load(node.moves), node.moves.frames, jpeg(node.moves));
  const crashImg = prepareSheet(await load(node.crashing), node.crashing.frames, false);
  const normalImg = prepareSheet(await load(node.normal), [nb], jpeg(node.normal));
  // A sheet without a clean grid (e.g. AI art that only looks like pixel art) sets `grid` in
  // assets.json: { x: { p, origin }, y: { p, origin } } in source pixels.
  const gMoves = node.moves.grid ?? sheetGrid(movesImg, node.moves.frames);
  const gCrash = node.crashing.grid ?? sheetGrid(crashImg, node.crashing.frames);
  const gNormal = node.normal.grid ?? sheetGrid(normalImg, [nb]);
  const movesViews = ownedViews(movesImg, node.moves.frames);
  const crashViews = ownedViews(crashImg, node.crashing.frames);
  return {
    moves: node.moves.frames.map((b, k) => sampleNative(movesViews[k], b, gMoves)),
    crash: node.crashing.frames.map((b, k) => sampleNative(crashViews[k], b, gCrash)),
    normal: sampleNative(normalImg, nb, gNormal),
    gMoves, gCrash, gNormal,
  };
}

/**
 * A slimmer build for one native pose, leaving the head as drawn: every row from the top of the
 * shirt down is squeezed toward the shirt's centre column by `factor` (eased in over `ramp` rows
 * so the shoulders do not step). The squeeze maps columns the same way on every row, so vertical
 * lines stay straight; edges it leaves open get the pose's outline colour back. `colors` are the
 * shirt's colours (hex), which find where the body starts.
 */
function slim(pose, { factor, colors, ramp = 4, crash = true }) {
  const { data, w, h } = pose;
  const ref = colors.map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)));
  const shirt = (i) => data[i + 3] >= 128 && ref.some(([r, g, b]) => Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) < 30);
  // The body starts at the first of three rows that each hold at least 35% of the busiest row's
  // shirt texels (darker hair shares some shirt colours, but not row after row); its centre is
  // the mean of the shirt texels below.
  const rows = [];
  for (let y = 0; y < h; y++) {
    const xs = [];
    for (let x = 0; x < w; x++) if (shirt((y * w + x) * 4)) xs.push(x);
    rows.push(xs);
  }
  const most = Math.max(...rows.map((r) => r.length));
  if (most < 3) return pose;
  const full = (y) => (rows[y]?.length ?? 0) >= most * 0.35;
  const y0 = rows.findIndex((r, y) => full(y) && full(y + 1) && full(y + 2));
  const below = rows.slice(y0).flat();
  const cx = below.reduce((t, x) => t + x, 0) / below.length + 0.5;
  // The outline colour: the darkest opaque colour of the pose.
  let dark = null, lum = 1e9;
  for (let i = 0; i < data.length; i += 4) {
    const l = data[i] + data[i + 1] + data[i + 2];
    if (data[i + 3] >= 128 && l < lum) { lum = l; dark = [data[i], data[i + 1], data[i + 2]]; }
  }
  const out = Buffer.from(data);
  const squeezed = new Uint8Array(w * h);
  for (let y = y0; y < h; y++) {
    const f = 1 - (1 - factor) * Math.min(1, (y - y0 + 1) / ramp);
    for (let x = 0; x < w; x++) {
      const src = Math.floor(cx + (x + 0.5 - cx) / f);
      const o = (y * w + x) * 4;
      if (src < 0 || src >= w) { out.fill(0, o, o + 4); continue; }
      data.copy(out, o, (y * w + src) * 4, (y * w + src) * 4 + 4);
      squeezed[y * w + x] = 1;
    }
  }
  // Close the outline: a see-through texel beside a coloured (not outline) texel of the squeezed
  // rows becomes outline.
  const isDark = (i) => out[i] + out[i + 1] + out[i + 2] < lum + 90;
  const add = [];
  for (let y = y0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (out[o + 3] >= 128) continue;
    for (const xx of [x - 1, x + 1]) {
      if (xx < 0 || xx >= w || !squeezed[y * w + xx]) continue;
      const i = (y * w + xx) * 4;
      if (out[i + 3] >= 128 && !isDark(i)) { add.push(o); break; }
    }
  }
  for (const o of add) { out[o] = dark[0]; out[o + 1] = dark[1]; out[o + 2] = dark[2]; out[o + 3] = 255; }
  // Trim see-through columns at the sides, so frames() centres the new width.
  let x0 = w, x1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (out[(y * w + x) * 4 + 3] >= 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); }
  return crop({ data: out, w, h }, { x: x0, y: 0, w: x1 - x0 + 1, h });
}

/** `group`: the assets.json folder the character is in (mainCharacters, or npcs for an NPC). */
async function buildCharacter(name, group = 'mainCharacters') {
  const node = index.images[group][name];
  const out = path.join(assetsDir, path.dirname(node.moves.path), 'game');
  const rel = (f) => path.relative(assetsDir, path.join(out, f)).split(path.sep).join('/');
  let { moves, crash, normal, gMoves, gCrash, gNormal } = await nativePoses(node);
  // A character drawn too broad for the cast sets `slim` in assets.json (see slim()).
  if (node.slim) {
    moves = moves.map((p) => slim(p, node.slim));
    // The standing pose (idle) can take its own, usually stronger, squeeze: `idleFactor`.
    normal = slim(normal, { ...node.slim, factor: node.slim.idleFactor ?? node.slim.factor });
    if (node.slim.crash !== false) crash = crash.map((p) => slim(p, node.slim));
  }

  // Move texels are 1 lp. normal.png has the same art-pixel size. The crash sheet shares the moves
  // sheet's canvas, so its texels are scaled by the grid ratio on each axis to match on screen. A
  // crash sheet that draws the character bigger than the moves sheet sets `artScale` (crash size /
  // moves size, default 1) in assets.json, which shrinks its texels back to the moves' size.
  const lpMoves = [1, 1];
  const s = node.crashing.artScale ?? 1;
  const lpCrash = [gCrash.x.p / gMoves.x.p / s, gCrash.y.p / gMoves.y.p / s];
  // A character drawn inside a picture (Ze Rafael's elevator) sets `frameSize` for bigger move
  // frames, and each sheet's `feetInset`: source px from the bottom of its pose boxes up to the
  // character's feet. The game lowers those frames by that many texels, so the character stands
  // on the feet line like everyone else and the picture hangs below it.
  const fs2 = node.frameSize ?? { w: FRAME, h: FRAME };
  const sz = `${fs2.w}x${fs2.h}`;
  const feet = (e, g) => Math.round((e.feetInset ?? 0) / g.y.p);
  const fMoves = feet(node.moves, gMoves);
  const mv = frames([moves[0], normal, moves[2], moves[3], moves[4]], fs2);
  const cr = frames([crash[2], crash[3], crash[4], crash[5]]);
  const strips = {
    // Idle is normal.png alone: it is a cleaner, higher-detail drawing than moves pose 1.
    idle: [`Idle (${sz}).png`, [mv[1]], lpMoves, feet(node.normal, gNormal)],
    doubleJump: [`Double Jump (${sz}).png`, [mv[2], mv[3]], lpMoves, fMoves],
    jump: [`Jump (${sz}).png`, [mv[3]], lpMoves, fMoves],
    fall: [`Fall (${sz}).png`, [mv[4]], lpMoves, fMoves],
    crash: [`Crash (${cr[0].w}x${cr[0].h}).png`, cr, lpCrash, feet(node.crashing, gCrash)],
  };
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  delete node.hd;
  node.sprites = {};
  for (const [key, [file, list, [kx, ky], feetTexels]] of Object.entries(strips)) {
    await writeStrip(list, path.join(out, file));
    const { w, h } = list[0];
    node.sprites[key] = {
      path: rel(file), width: w * list.length, height: h, frameWidth: w, frameHeight: h,
      type: 'animation', frames: list.length,
      lpPerTexelX: Number(kx.toFixed(4)), lpPerTexelY: Number(ky.toFixed(4)),
      ...(feetTexels ? { feetTexels } : {}),
    };
  }
  node.sprites.note = 'Generated by tools/make_custom_sprites.mjs: one texel per source art pixel, sampled on the detected grid. idle = normal only, doubleJump = poses 3-4, jump = 4, fall = 5, crash = crash poses 3-6 (impact, dizzy, dizzy, dazed). Drawn bottom-centre anchored (feet on the second-to-last row), each texel lpPerTexelX × lpPerTexelY lp, rounded to whole device pixels';
  const f = (g) => `${g.x.p.toFixed(2)}×${g.y.p.toFixed(2)}`;
  console.log(`${name}: grids moves ${f(gMoves)}, crash ${f(gCrash)}, normal ${f(gNormal)}; poses ${moves.map((m) => m.w + 'x' + m.h).join(' ')} → ${out}`);
  return normal;
}

/** PWA icons: Bia and Biel's idle poses side by side on the sky colour, integer-scaled. */
async function buildIcons(poses) {
  const gap = 2;
  const w = poses.reduce((n, p) => n + p.w, 0) + gap * (poses.length - 1);
  const h = Math.max(...poses.map((p) => p.h));
  const art = Buffer.alloc(w * h * 4);
  let x0 = 0;
  for (const p of poses) {
    for (let y = 0; y < p.h; y++) p.data.copy(art, ((y + h - p.h) * w + x0) * 4, y * p.w * 4, (y + 1) * p.w * 4);
    x0 += p.w + gap;
  }
  const dir = path.join(assetsDir, 'icons');
  fs.mkdirSync(dir, { recursive: true });
  for (const [size, file] of [[192, 'icon-192.png'], [512, 'icon-512.png'], [180, 'apple-touch-icon.png']]) {
    const k = Math.max(1, Math.floor((size * 0.78) / Math.max(w, h)));
    const sprite = await sharp(art, { raw: { width: w, height: h, channels: 4 } })
      .resize(w * k, h * k, { kernel: 'nearest' }).png().toBuffer();
    await sharp({ create: { width: size, height: size, channels: 4, background: '#4FA8E8' } })
      .composite([{ input: sprite, left: Math.floor((size - w * k) / 2), top: Math.floor((size - h * k) / 2) }])
      .png().toFile(path.join(dir, file));
  }
  console.log(`icons → ${dir}`);
}

/**
 * The sky: the source art (a 2000 × 2000 JPEG of 16 px art pixels) sampled at one texel per art
 * pixel, which also drops the JPEG noise. `fillBelow` is its bottom row's colour, which the game
 * paints under the image on views taller than it.
 */
async function buildSky() {
  const bg = index.images.background;
  const src = bg.skySource;
  const img = await loadRGBA(path.join(assetsDir, src.path));
  const sky = sampleNative(img, { x: 0, y: 0, w: img.w, h: img.h }, src.grid);
  const file = `Sky (${sky.w}x${sky.h}).png`;
  const rel = path.posix.join(path.posix.dirname(src.path), file);
  await sharp(sky.data, { raw: { width: sky.w, height: sky.h, channels: 4 } }).png().toFile(path.join(assetsDir, rel));
  // The most common colour of the bottom row.
  const counts = new Map();
  for (let x = 0; x < sky.w; x++) {
    const i = ((sky.h - 1) * sky.w + x) * 4;
    const hex = '#' + [0, 1, 2].map((c) => sky.data[i + c].toString(16).padStart(2, '0')).join('');
    counts.set(hex, (counts.get(hex) ?? 0) + 1);
  }
  const fillBelow = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  bg.sky = {
    path: rel, width: sky.w, height: sky.h, type: 'image', fillBelow,
    note: 'Generated by tools/make_custom_sprites.mjs from skySource, one texel per art pixel. Drawn at 3 lp per texel, mirrored every other tile so it wraps, moving with the world at a fraction of its speed (BackgroundView)',
  };
  console.log(`sky: ${sky.w}x${sky.h}, fill below ${fillBelow} → ${rel}`);
}

// Run directly (`npm run sprites`) it builds everything; imported, it only lends its helpers
// (e.g. to find a sheet's art-pixel grid before editing the source art).
export { loadRGBA, prepareSheet, sheetGrid };
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const idle = {};
  for (const { id } of index.roles.characters) idle[id] = await buildCharacter(id);
  for (const { id } of index.roles.npcs ?? []) await buildCharacter(id, 'npcs');
  await buildIcons([idle.bia, idle.biel]);
  await buildSky();
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2) + '\n');
  console.log('assets.json updated');
}
