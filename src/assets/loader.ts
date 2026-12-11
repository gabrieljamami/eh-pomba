/**
 * Asset loader: reads assets/assets.json (served at ./assets.json, entry paths relative to it),
 * loads textures for pixel art and builds frame tables. Game code looks assets up by their
 * dotted key under `images` (e.g. "mainCharacters.bia.sprites.idle") or through `roles`.
 */
import * as THREE from 'three';

export interface Entry {
  path: string;
  width: number;
  height: number;
  type: 'image' | 'animation' | 'grid' | 'frames';
  frames?: number | { x: number; y: number; w: number; h: number }[];
  frameWidth?: number;
  frameHeight?: number;
  columns?: number;
  rows?: number;
  chars?: string[];
  offsetY?: number;
  /** Character frames: lp per texel on each axis (native-resolution art). */
  lpPerTexelX?: number;
  lpPerTexelY?: number;
  /**
   * Character frames drawn inside a picture (Ze Rafael's elevator): texel rows between the frame's
   * feet row and the character's feet. The frame is lowered by that much.
   */
  feetTexels?: number;
}

export interface Sheet {
  key: string;
  image: HTMLImageElement | HTMLCanvasElement;
  texture: THREE.Texture;
  width: number;
  height: number;
}

/** A pixel rectangle on a sheet. */
export interface Frame {
  sheet: Sheet;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type TileRow = [number, number][];

export interface PillarSkinDef {
  bottomCap: TileRow;
  bottomBody: TileRow[];
  topCap: TileRow;
  topBody: TileRow[];
  flipTopCap: boolean;
}

export interface AnimRef {
  key: string;
  frames?: number[];
  fps?: number;
}

export interface CharacterAnims {
  idle: AnimRef;
  doubleJump?: AnimRef;
  jump?: AnimRef;
  fall?: AnimRef;
  /** Death animation; the first frame is shown during the hit-stop. */
  hit?: AnimRef;
  /** Game Over pose: a key and a frame index. */
  dazed?: { key: string; frame: number };
}

export interface CharacterDef {
  id: string;
  name: string;
  /** Native-resolution frames (64 × 64 moves), drawn in the full-resolution character pass. */
  anims: CharacterAnims;
}

export interface Roles {
  font: string[];
  fontAccents: string[];
  buttons: string;
  particles: string[];
  playerSpawn: string;
  backgroundTiles: string[];
  /** The sky picture behind everything (an `image` entry with `fillBelow`, see BackgroundView). */
  sky: string;
  /** The logo: the pair of doves in one picture (2 frames, wings out of phase): the title screen. */
  dove: string;
  /** One dove (2 frames: wings up, wings down): the pair crossing the sky, as part of the scenery. */
  doveFar: string;
  obstacleTileset: string;
  pillarSkins: Record<string, PillarSkinDef>;
  groundTiles: { top: [number, number]; fill: [number, number] };
  characters: CharacterDef[];
  /**
   * NPCs: characters that only appear in scenes, never in the carousel or a race (Japinha, in
   * the easter egg, GDD §8.6). Same shape as a character; their frames are built by `npm run sprites`.
   */
  npcs?: CharacterDef[];
  [k: string]: unknown;
}

interface Index {
  defaultFps: number;
  roles: Roles;
  images: Record<string, unknown>;
}

export class Assets {
  readonly roles: Roles;
  readonly defaultFps: number;
  private sheets = new Map<string, Sheet>();
  private base: URL;
  private index: Index;

  private constructor(index: Index, base: URL) {
    this.index = index;
    this.roles = index.roles;
    this.defaultFps = index.defaultFps ?? 20;
    this.base = base;
  }

  static async load(url = './assets.json'): Promise<Assets> {
    const abs = new URL(url, document.baseURI);
    const res = await fetch(abs);
    if (!res.ok) throw new Error(`Could not load ${abs}: ${res.status}`);
    return new Assets((await res.json()) as Index, abs);
  }

  entry(key: string): Entry {
    let node: unknown = this.index.images;
    for (const part of key.split('.')) {
      node = (node as Record<string, unknown> | undefined)?.[part];
    }
    if (!node || typeof (node as Entry).path !== 'string') throw new Error(`No asset "${key}"`);
    return node as Entry;
  }

  has(key: string): boolean {
    try {
      this.entry(key);
      return true;
    } catch {
      return false;
    }
  }

  /** Loads the given keys' images (skips ones already loaded). */
  async preload(keys: string[], onProgress?: (done: number, total: number) => void): Promise<void> {
    const todo = [...new Set(keys)].filter((k) => !this.sheets.has(k));
    let done = 0;
    await Promise.all(
      todo.map(async (key) => {
        const e = this.entry(key);
        const img = new Image();
        img.decoding = 'async';
        img.src = new URL(e.path.split('/').map(encodeURIComponent).join('/'), this.base).href;
        await img.decode();
        this.sheets.set(key, makeSheet(key, img));
        onProgress?.(++done, todo.length);
      }),
    );
  }

  /** Registers a runtime-generated sheet (procedural icons). */
  addCanvas(key: string, canvas: HTMLCanvasElement): Sheet {
    const s = makeSheet(key, canvas);
    this.sheets.set(key, s);
    return s;
  }

  sheet(key: string): Sheet {
    const s = this.sheets.get(key);
    if (!s) throw new Error(`Sheet "${key}" not preloaded`);
    return s;
  }

  isLoaded(key: string): boolean {
    return this.sheets.has(key);
  }

  /** All frames of an entry: one for images, the strip for animations, cells for grids, boxes for frames. */
  frames(key: string): Frame[] {
    const e = this.entry(key);
    const sheet = this.sheet(key);
    if (e.type === 'image') return [{ sheet, x: 0, y: 0, w: e.width, h: e.height }];
    if (e.type === 'animation') {
      const n = e.frames as number;
      return Array.from({ length: n }, (_, i) => ({
        sheet, x: i * e.frameWidth!, y: 0, w: e.frameWidth!, h: e.frameHeight!,
      }));
    }
    if (e.type === 'grid') {
      const out: Frame[] = [];
      for (let r = 0; r < e.rows!; r++) {
        for (let c = 0; c < e.columns!; c++) {
          out.push({ sheet, x: c * e.frameWidth!, y: r * e.frameHeight!, w: e.frameWidth!, h: e.frameHeight! });
        }
      }
      return out;
    }
    return (e.frames as { x: number; y: number; w: number; h: number }[]).map((b) => ({ sheet, ...b }));
  }

  /** A grid cell by (column, row). */
  tile(key: string, col: number, row: number): Frame {
    const e = this.entry(key);
    return { sheet: this.sheet(key), x: col * e.frameWidth!, y: row * e.frameHeight!, w: e.frameWidth!, h: e.frameHeight! };
  }

  /** Every image key a character needs. */
  characterKeys(c: CharacterDef): string[] {
    const keys: string[] = [];
    for (const a of Object.values(c.anims)) if (a && this.has(a.key)) keys.push(a.key);
    return keys;
  }
}

function makeSheet(key: string, image: HTMLImageElement | HTMLCanvasElement): Sheet {
  const texture = image instanceof HTMLCanvasElement ? new THREE.CanvasTexture(image) : new THREE.Texture(image);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return { key, image, texture, width: image.width, height: image.height };
}
