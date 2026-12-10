/**
 * Renderer, orthographic camera, low-res render target and integer upscale (GDD §11.6).
 * The scene is drawn in logical pixels (lp) into a viewW × viewH target, then blitted to the
 * canvas at an integer scale in device pixels, so every lp is a crisp square.
 */
import * as THREE from 'three';
import { MAX_VIEW_H, MAX_VIEW_W, PLAY_H, PLAY_W } from '../config';

export interface Layout {
  scale: number; // device px per lp
  dpr: number;
  viewW: number;
  viewH: number;
  /** Extra lp shown above the playfield (playfield y = 0 is this far below the view top). */
  topExtra: number;
  /** CSS px per lp. */
  cssPerLp: number;
  /** Canvas rect in CSS px. */
  left: number;
  top: number;
  cssW: number;
  cssH: number;
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  /**
   * Drawn after the upscale, straight to the canvas at full resolution, with the same lp camera:
   * the custom characters' native-resolution frames (finer than 1 lp per texel) live here.
   */
  readonly hdScene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(0, PLAY_W, 0, PLAY_H, -10, 10);
  layout!: Layout;
  private target: THREE.WebGLRenderTarget;
  private blitScene = new THREE.Scene();
  private blitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private blitMat: THREE.MeshBasicMaterial;
  private listeners: ((l: Layout) => void)[] = [];

  constructor(readonly canvas: HTMLCanvasElement) {
    THREE.ColorManagement.enabled = false;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.setPixelRatio(1);
    this.renderer.autoClear = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setClearColor(0x4fa8e8, 1);
    this.target = new THREE.WebGLRenderTarget(PLAY_W, PLAY_H, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      generateMipmaps: false,
      depthBuffer: false,
    });
    this.blitMat = new THREE.MeshBasicMaterial({ map: this.target.texture, depthTest: false, depthWrite: false });
    this.blitMat.toneMapped = false;
    this.blitScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blitMat));
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
    // The on-screen keyboard was ignored while typing (below): catch up once it closes.
    document.addEventListener('focusout', () => setTimeout(() => this.resize(), 300));
  }

  /** The phone keyboard opening or closing for a text field (same width, any height). */
  private keyboardResize(cssW: number): boolean {
    const a = document.activeElement;
    const typing = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement;
    return typing && this.layout !== undefined && cssW === this.lastCssW;
  }

  private lastCssW = 0;
  private lastCssH = 0;
  private lastDpr = 0;

  onResize(fn: (l: Layout) => void): void {
    this.listeners.push(fn);
    fn(this.layout);
  }

  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const cssW = window.innerWidth;
    const cssH = window.innerHeight;
    // Rebuilding the screens while a field has focus would replace that field and close the
    // keyboard (iOS), so keep the layout until typing ends.
    if (this.keyboardResize(cssW)) return;
    const dprNow = window.devicePixelRatio || 1;
    if (cssW === this.lastCssW && cssH === this.lastCssH && dprNow === this.lastDpr) return;
    this.lastCssW = cssW;
    this.lastCssH = cssH;
    this.lastDpr = dprNow;
    const devW = Math.floor(cssW * dpr);
    const devH = Math.floor(cssH * dpr);
    const scale = Math.max(1, Math.floor(Math.min(devW / PLAY_W, devH / PLAY_H)));
    const viewW = Math.max(PLAY_W, Math.min(MAX_VIEW_W, Math.floor(devW / scale)));
    const viewH = Math.max(PLAY_H, Math.min(MAX_VIEW_H, Math.floor(devH / scale)));
    const topExtra = Math.floor((viewH - PLAY_H) * 0.4);
    const pxW = viewW * scale;
    const pxH = viewH * scale;
    this.canvas.width = pxW;
    this.canvas.height = pxH;
    const w = pxW / dpr;
    const h = pxH / dpr;
    const left = Math.round((cssW - w) / 2);
    const top = Math.round((cssH - h) / 2);
    Object.assign(this.canvas.style, { width: `${w}px`, height: `${h}px`, left: `${left}px`, top: `${top}px` });
    this.renderer.setSize(pxW, pxH, false);
    this.target.setSize(viewW, viewH);
    // y-down camera: top edge is playfield y = -topExtra.
    this.camera.left = 0;
    this.camera.right = viewW;
    this.camera.top = -topExtra;
    this.camera.bottom = viewH - topExtra;
    this.camera.updateProjectionMatrix();
    this.layout = { scale, dpr, viewW, viewH, topExtra, cssPerLp: scale / dpr, left, top, cssW: w, cssH: h };
    for (const fn of this.listeners) fn(this.layout);
  }

  /** Offsets the camera (screen shake), in whole lp. */
  setShake(dx: number, dy: number): void {
    this.camera.position.set(-dx, -dy, 0);
  }

  /**
   * Renders the low-res scene, upscales it, then draws the hd pass on top, clipped to the area
   * above `clipBelowY` (playfield lp) so a falling character still disappears behind the ground.
   */
  render(clipBelowY: number): void {
    const r = this.renderer;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    r.render(this.blitScene, this.blitCamera);
    const l = this.layout;
    const clipPx = Math.max(0, Math.min(l.viewH, clipBelowY - this.camera.top - this.camera.position.y) * l.scale);
    r.setScissorTest(true);
    r.setScissor(0, l.viewH * l.scale - clipPx, l.viewW * l.scale, clipPx);
    r.render(this.hdScene, this.camera);
    r.setScissorTest(false);
  }

  get info(): THREE.WebGLInfo {
    return this.renderer.info;
  }
}
