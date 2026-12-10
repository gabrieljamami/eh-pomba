/**
 * Bitmap font (GDD §9.1): the pack's 8×10 grid plus the custom 8×14 accent strip.
 * Glyph lookup is built from each entry's `chars` array. Unknown characters warn in dev and
 * render as a blank cell. Used both in WebGL (HUD) and for DOM canvases (menus).
 */
import type { Assets, Frame } from '../assets/loader';
import type { Draw2D } from './sprites';

export type FontColor = 'white' | 'black';

interface Glyph {
  frame: Frame;
  offsetY: number;
}

export const GLYPH_W = 8;
export const GLYPH_H = 10;
/** Height of a text line including room for accents above (2) and the cedilla below (2). */
export const LINE_H = 14;
const LINE_TOP = 2;

export class BitmapFont {
  private glyphs: Record<FontColor, Map<string, Glyph>> = { white: new Map(), black: new Map() };
  private warned = new Set<string>();

  constructor(assets: Assets) {
    const [white, black] = assets.roles.font;
    const [aWhite, aBlack] = assets.roles.fontAccents;
    this.add(assets, 'white', white);
    this.add(assets, 'black', black);
    this.add(assets, 'white', aWhite);
    this.add(assets, 'black', aBlack);
  }

  static keys(assets: Assets): string[] {
    return [...assets.roles.font, ...assets.roles.fontAccents];
  }

  private add(assets: Assets, color: FontColor, key: string): void {
    const e = assets.entry(key);
    const offsetY = e.offsetY ?? 0;
    (e.chars ?? []).forEach((row, r) => {
      [...row].forEach((ch, c) => {
        this.glyphs[color].set(ch, { frame: assets.tile(key, c, r), offsetY });
      });
    });
  }

  glyph(ch: string, color: FontColor): Glyph | null {
    const g = this.glyphs[color].get(ch);
    if (!g && ch !== ' ' && !this.warned.has(ch)) {
      this.warned.add(ch);
      if (import.meta.env?.DEV) console.warn(`[font] no glyph for "${ch}"`);
    }
    return g ?? null;
  }

  width(text: string): number {
    return [...text].length * GLYPH_W;
  }

  /** Draws text in WebGL with its top-left at (x, y) (top of the base glyph cell). */
  drawGL(draw: Draw2D, layer: number, text: string, x: number, y: number, scale: number, color: FontColor, o?: { alpha?: number; r?: number; g?: number; b?: number }): void {
    let cx = x;
    for (const ch of text.toUpperCase()) {
      const g = this.glyph(ch, color);
      if (g) draw.spriteTL(layer, g.frame, cx, y + g.offsetY * scale, { scale, alpha: o?.alpha, r: o?.r, g: o?.g, b: o?.b });
      cx += GLYPH_W * scale;
    }
  }

  /** White text with a 1-glyph-pixel dark outline, drawn in WebGL. */
  drawOutlinedGL(draw: Draw2D, layer: number, text: string, x: number, y: number, scale: number, gold = false): void {
    const d = scale;
    for (const [ox, oy] of OUTLINE) this.drawGL(draw, layer, text, x + ox * d, y + oy * d, scale, 'black');
    this.drawGL(draw, layer + 0.5, text, x, y, scale, 'white', gold ? GOLD : undefined);
  }

  /**
   * Renders text to a canvas at 1 px per glyph pixel (the DOM scales it up, pixelated).
   * With `outline`, a 1 px dark outline surrounds the glyphs (canvas grows by 2 px).
   */
  canvas(text: string, o: { color?: FontColor; outline?: boolean; shadow?: boolean; gold?: boolean; tint?: string } = {}): HTMLCanvasElement {
    const up = text.toUpperCase();
    const pad = o.outline ? 1 : 0;
    const shadow = o.shadow ? 1 : 0;
    const c = document.createElement('canvas');
    c.width = Math.max(1, this.width(up) + pad * 2 + shadow);
    c.height = LINE_H + pad * 2 + shadow;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    const blit = (color: FontColor, dx: number, dy: number) => {
      let x = pad + dx;
      for (const ch of up) {
        const gl = this.glyph(ch, color);
        if (gl) {
          const f = gl.frame;
          g.drawImage(f.sheet.image, f.x, f.y, f.w, f.h, x, pad + dy + LINE_TOP + gl.offsetY, f.w, f.h);
        }
        x += GLYPH_W;
      }
    };
    if (o.outline) for (const [ox, oy] of OUTLINE) blit('black', ox, oy);
    if (o.shadow) blit('black', 1, 1);
    blit(o.color ?? 'white', 0, 0);
    // Gold, or any other colour (`tint`, a CSS colour): multiplies the white glyphs.
    const tint = o.tint ?? (o.gold ? '#F6C343' : null);
    if (tint) {
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = tint;
      // Tint only the glyph pixels: multiply, then restore the alpha mask.
      const mask = document.createElement('canvas');
      mask.width = c.width;
      mask.height = c.height;
      const mg = mask.getContext('2d')!;
      mg.drawImage(c, 0, 0);
      g.fillRect(0, 0, c.width, c.height);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(mask, 0, 0);
      g.globalCompositeOperation = 'source-over';
    }
    return c;
  }
}

const OUTLINE: [number, number][] = [
  [-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1],
];
const GOLD = { r: 0xf6 / 255, g: 0xc3 / 255, b: 0x43 / 255 };
