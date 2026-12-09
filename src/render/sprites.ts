/**
 * Batched 2D sprite drawing on top of Three.js (GDD §11.3).
 *
 * One InstancedMesh per (layer, texture), created on first use and refilled every frame.
 * Each instance carries its source rect (aRect), a tint/alpha (aTint) and a white-flash amount
 * (aFlash). Draw order is layer order, then call order inside a layer. No allocations per
 * frame once the batches exist.
 */
import * as THREE from 'three';
import type { Frame, Sheet } from '../assets/loader';

const VERT = /* glsl */ `
attribute vec4 aRect;   // u0, vTop, du, dv (dv is negative: flipY textures)
attribute vec4 aTint;   // rgb multiply, alpha
attribute float aFlash; // 0..1 mix to white
varying vec2 vUv;
varying vec4 vTint;
varying float vFlash;
void main() {
  vec2 p = position.xy + 0.5;        // 0..1, y = 0 at the sprite's top (camera is y-down)
  vUv = vec2(aRect.x + p.x * aRect.z, aRect.y + p.y * aRect.w);
  vTint = aTint;
  vFlash = aFlash;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`;

const FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv;
varying vec4 vTint;
varying float vFlash;
void main() {
  vec4 c = texture2D(map, vUv);
  if (c.a < 0.5) discard;
  vec3 rgb = mix(c.rgb * vTint.rgb, vec3(1.0), vFlash);
  gl_FragColor = vec4(rgb, vTint.a);
}`;

export interface DrawOpts {
  /** Destination size in lp (defaults to the frame size × scale). */
  w?: number;
  h?: number;
  scale?: number;
  sx?: number;
  sy?: number;
  rot?: number; // radians
  flipX?: boolean;
  flipY?: boolean;
  alpha?: number;
  flash?: number;
  r?: number;
  g?: number;
  b?: number;
}

class Batch {
  mesh: THREE.InstancedMesh;
  rect: THREE.InstancedBufferAttribute;
  tint: THREE.InstancedBufferAttribute;
  flash: THREE.InstancedBufferAttribute;
  count = 0;
  capacity: number;

  constructor(
    readonly sheet: Sheet,
    readonly layer: number,
    capacity: number,
    geometry: THREE.PlaneGeometry,
  ) {
    this.capacity = capacity;
    const geo = geometry.clone();
    this.rect = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.tint = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.flash = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aRect', this.rect);
    geo.setAttribute('aTint', this.tint);
    geo.setAttribute('aFlash', this.flash);
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: sheet.texture } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = layer;
    this.mesh.count = 0;
  }
}

const m4 = new THREE.Matrix4();
const pos = new THREE.Vector3();
const quat = new THREE.Quaternion();
const scl = new THREE.Vector3();
const zAxis = new THREE.Vector3(0, 0, 1);

export class Draw2D {
  readonly group = new THREE.Group();
  private batches = new Map<string, Batch>();
  private list: Batch[] = [];
  private geometry = new THREE.PlaneGeometry(1, 1);
  /** A 1×1 white sheet for solid rectangles. */
  readonly white: Frame;

  constructor() {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 1, 1);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    const sheet: Sheet = { key: '__white', image: c, texture: tex, width: 1, height: 1 };
    this.white = { sheet, x: 0, y: 0, w: 1, h: 1 };
  }

  begin(): void {
    for (const b of this.list) b.count = 0;
  }

  end(): void {
    for (const b of this.list) {
      b.mesh.count = b.count;
      if (b.count === 0) continue;
      b.mesh.instanceMatrix.needsUpdate = true;
      b.rect.needsUpdate = true;
      b.tint.needsUpdate = true;
      b.flash.needsUpdate = true;
    }
  }

  private batch(sheet: Sheet, layer: number): Batch {
    const id = `${layer}|${sheet.key}`;
    let b = this.batches.get(id);
    if (b && b.count < b.capacity) return b;
    if (b) {
      // Grow (rare): replace with a bigger batch and copy what was written this frame.
      const bigger = new Batch(sheet, layer, b.capacity * 2, this.geometry);
      (bigger.rect.array as Float32Array).set(b.rect.array as Float32Array);
      (bigger.tint.array as Float32Array).set(b.tint.array as Float32Array);
      (bigger.flash.array as Float32Array).set(b.flash.array as Float32Array);
      (bigger.mesh.instanceMatrix.array as Float32Array).set(b.mesh.instanceMatrix.array as Float32Array);
      bigger.count = b.count;
      this.group.remove(b.mesh);
      b.mesh.geometry.dispose();
      (b.mesh.material as THREE.Material).dispose();
      this.list[this.list.indexOf(b)] = bigger;
      b = bigger;
    } else {
      b = new Batch(sheet, layer, 64, this.geometry);
      this.list.push(b);
    }
    this.batches.set(id, b);
    this.group.add(b.mesh);
    return b;
  }

  /** Draws a frame centred on (cx, cy) in lp. */
  sprite(layer: number, f: Frame, cx: number, cy: number, o?: DrawOpts): void {
    const b = this.batch(f.sheet, layer);
    const i = b.count++;
    const scale = o?.scale ?? 1;
    const w = (o?.w ?? f.w * scale) * (o?.sx ?? 1) * (o?.flipX ? -1 : 1);
    const h = (o?.h ?? f.h * scale) * (o?.sy ?? 1) * (o?.flipY ? -1 : 1);
    pos.set(cx, cy, 0);
    quat.setFromAxisAngle(zAxis, o?.rot ?? 0);
    scl.set(w, h, 1);
    m4.compose(pos, quat, scl);
    b.mesh.setMatrixAt(i, m4);
    const sw = f.sheet.width;
    const sh = f.sheet.height;
    const r = b.rect.array as Float32Array;
    // Inset by a hair so nearest sampling never bleeds into the neighbouring cell.
    const e = 0.001;
    r[i * 4] = (f.x + e) / sw;
    r[i * 4 + 1] = 1 - (f.y + e) / sh;
    r[i * 4 + 2] = (f.w - 2 * e) / sw;
    r[i * 4 + 3] = -(f.h - 2 * e) / sh;
    const t = b.tint.array as Float32Array;
    t[i * 4] = o?.r ?? 1;
    t[i * 4 + 1] = o?.g ?? 1;
    t[i * 4 + 2] = o?.b ?? 1;
    t[i * 4 + 3] = o?.alpha ?? 1;
    (b.flash.array as Float32Array)[i] = o?.flash ?? 0;
  }

  /** Draws a frame with its top-left corner at (x, y). */
  spriteTL(layer: number, f: Frame, x: number, y: number, o?: DrawOpts): void {
    const scale = o?.scale ?? 1;
    const w = o?.w ?? f.w * scale;
    const h = o?.h ?? f.h * scale;
    this.sprite(layer, f, x + w / 2, y + h / 2, o);
  }

  /** Solid rectangle (top-left x, y). Colour as 0xRRGGBB. */
  rect(layer: number, x: number, y: number, w: number, h: number, color: number, alpha = 1): void {
    this.sprite(layer, this.white, x + w / 2, y + h / 2, {
      w, h, alpha, r: ((color >> 16) & 255) / 255, g: ((color >> 8) & 255) / 255, b: (color & 255) / 255,
    });
  }

  get drawCalls(): number {
    let n = 0;
    for (const b of this.list) if (b.count > 0) n++;
    return n;
  }
}
