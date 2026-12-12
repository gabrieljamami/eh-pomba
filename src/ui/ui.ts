/**
 * DOM overlay screens (GDD §9). The overlay root is sized in logical pixels and scaled with a
 * CSS transform to sit exactly over the canvas, so every child is laid out in lp. All text is
 * bitmap text rendered to small canvases (pixelated). The root ignores pointer events: only
 * buttons take them, so taps anywhere else reach the game canvas.
 */
import type { Assets, Frame } from '../assets/loader';
import type { BitmapFont } from '../render/font';
import type { Layout } from '../render/stage';
import { MAX_SOLO_LIVES, VOLUME_STEPS } from '../save';
import { pt } from '../strings';
import { iconCanvas, type IconName } from './icons';

export interface TitleData {
  overallBest: number;
  assist: boolean;
  muted: boolean;
}

/** The solo character pick (opened from UM JOGADOR). */
export interface CharSelectData {
  name: string;
  charBest: number;
  assist: boolean;
  /** Extra lives for the solo run, 0..MAX_SOLO_LIVES. */
  lives: number;
}

export interface GameOverData {
  score: number;
  best: number;
  charBest: number;
  newOverall: boolean;
  newChar: boolean;
  assist: boolean;
  /** The run had extra lives, so it set no record. */
  lives: boolean;
  /** The character's Game Over pose and its size in lp. */
  dazed: { frame: Frame; wLp: number; hLp: number };
}

export interface SettingsData {
  music: boolean;
  sfx: boolean;
  haptics: boolean;
  showHaptics: boolean;
  /** Assist mode only applies to solo runs: hidden while in a room. */
  showAssist: boolean;
  reducedMotion: boolean;
  assist: boolean;
  hazardOutline: boolean;
  /** 0..VOLUME_STEPS. */
  volume: number;
}

export type SettingKey = 'music' | 'sfx' | 'haptics' | 'reducedMotion' | 'assist' | 'hazardOutline';

export interface UiHandlers {
  /** Title: UM JOGADOR, to the character pick. */
  singlePlayer(): void;
  /** Character pick: play the solo run. */
  play(): void;
  prev(): void;
  next(): void;
  /** Character pick: one extra life fewer (-1) or more (+1). */
  lives(dir: number): void;
  openSettings(): void;
  closeSettings(): void;
  toggleMute(): void;
  toggleSetting(k: SettingKey): void;
  /** Volume one step up (+1) or down (-1). */
  stepVolume(delta: number): void;
  restart(): void;
  home(): void;
  resume(): void;
  multiplayer(): void;
  /** Team rooms (TIME X TIME). */
  teams(): void;
  uiTap(): void;
}

/**
 * Title layout (lp from the play top): the logo text, then the logo's pair of doves the game draws
 * at TITLE_DOVE_SCALE (its top at TITLE_DOVE_Y), then the best score and the menu.
 */
export const TITLE_DOVE_Y = 95;
export const TITLE_DOVE_SCALE = 4;
const TITLE_BEST_Y = 166;
const TITLE_MENU_Y = 200;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  parent?.appendChild(e);
  return e;
}

export function canvasFromFrame(f: Frame): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = f.w;
  c.height = f.h;
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  g.drawImage(f.sheet.image, f.x, f.y, f.w, f.h, 0, 0, f.w, f.h);
  return c;
}

export function sized(c: HTMLCanvasElement, scale: number): HTMLCanvasElement {
  c.style.width = `${c.width * scale}px`;
  c.style.height = `${c.height * scale}px`;
  c.classList.add('px');
  return c;
}

/** Greedy word wrap to at most `maxChars` per line. */
export function wrap(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if ([...next].length > maxChars && line) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export class Ui {
  readonly root: HTMLDivElement;
  private layout!: Layout;
  private title: HTMLDivElement;
  private charSelect: HTMLDivElement;
  private settings: HTMLDivElement;
  private gameOver: HTMLDivElement;
  private paused: HTMLDivElement;
  /** The settings button during a solo run (top-left). */
  private runSettings: HTMLDivElement;
  private runSettingsKey = '';
  private rotate: HTMLDivElement;
  private tap: HTMLDivElement;
  private debug: HTMLDivElement;
  private logo!: HTMLElement;

  constructor(
    host: HTMLElement,
    private assets: Assets,
    private font: BitmapFont,
    private h: UiHandlers,
  ) {
    this.root = el('div', 'ui', host);
    this.title = el('div', 'screen', this.root);
    this.charSelect = el('div', 'screen', this.root);
    this.settings = el('div', 'screen modal', this.root);
    this.gameOver = el('div', 'screen', this.root);
    this.runSettings = el('div', 'screen', this.root);
    this.paused = el('div', 'screen dim', this.root);
    this.rotate = el('div', 'rotate', host);
    this.tap = el('div', 'tapicon', this.root);
    this.debug = el('div', 'debug', host);
    for (const s of [this.title, this.charSelect, this.settings, this.gameOver, this.runSettings, this.paused]) s.hidden = true;
    this.rotate.hidden = true;
    this.tap.hidden = true;
    this.debug.hidden = true;
    this.tap.appendChild(sized(iconCanvas('finger'), 2));
    this.buildRotate();
  }

  // -------------------------------------------------------------------------
  // Building blocks
  // -------------------------------------------------------------------------

  /** Bitmap text block (wrapped lines), scale ≥ 2 for readability (GDD §12). */
  text(s: string, scale = 2, o: { gold?: boolean; tint?: string; outline?: boolean; color?: 'white' | 'black'; maxChars?: number } = {}): HTMLDivElement {
    const box = el('div', 'text');
    const maxChars = o.maxChars ?? Math.floor((this.layout?.viewW ?? 216) / (8 * scale)) - 1;
    for (const line of wrap(s, maxChars)) {
      box.appendChild(sized(this.font.canvas(line, { outline: o.outline ?? true, gold: o.gold, tint: o.tint, color: o.color }), scale));
    }
    return box;
  }

  button(icon: HTMLCanvasElement, scale: number, label: string, onClick: () => void, parent: HTMLElement): HTMLButtonElement {
    const b = el('button', 'btn', parent);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.appendChild(sized(icon, scale));
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      this.h.uiTap();
      onClick();
    });
    return b;
  }

  packButton(name: string, scale: number, label: string, onClick: () => void, parent: HTMLElement): HTMLButtonElement {
    return this.button(canvasFromFrame(this.assets.frames(`menu.buttons.${name}`)[0]), scale, label, onClick, parent);
  }

  at(e: HTMLElement, x: number | 'center', y: number, anchor: 'top' | 'bottom' = 'top'): HTMLElement {
    e.style.position = 'absolute';
    if (x === 'center') {
      e.style.left = '50%';
      e.style.transform = 'translateX(-50%)';
    } else e.style.left = `${x}px`;
    if (anchor === 'top') e.style.top = `${y + this.layout.topExtra}px`;
    else e.style.bottom = `${y}px`;
    return e;
  }

  /**
   * A button with a bitmap-text label on a panel-coloured plate. 2× text when it fits the
   * view, else 1×. `variant` 'go' is green (ready, start), 'danger' red (remove), 'share' sky
   * blue (invite), 'whatsapp' WhatsApp green.
   */
  textButton(label: string, onClick: () => void, parent: HTMLElement, o: { scale?: number; disabled?: boolean; variant?: 'go' | 'danger' | 'share' | 'whatsapp'; aria?: string } = {}): HTMLButtonElement {
    const b = el('button', `btn tbtn${o.variant ? ` ${o.variant}` : ''}`, parent);
    b.type = 'button';
    b.setAttribute('aria-label', o.aria ?? label);
    const fits = [...label].length * 16 + 16 <= (this.layout?.viewW ?? 216) - 8;
    b.appendChild(this.text(label, o.scale ?? (fits ? 2 : 1), { maxChars: 40 }));
    b.disabled = !!o.disabled;
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (b.disabled) return;
      this.h.uiTap();
      onClick();
    });
    return b;
  }

  get lay(): Layout {
    return this.layout;
  }

  setLayout(l: Layout): void {
    this.layout = l;
    Object.assign(this.root.style, {
      left: `${l.left}px`,
      top: `${l.top}px`,
      width: `${l.viewW}px`,
      height: `${l.viewH}px`,
      transform: `scale(${l.cssPerLp})`,
    });
    this.root.style.setProperty('--hit', `${44 / l.cssPerLp}px`);
    this.root.style.setProperty('--safe-top', `calc(env(safe-area-inset-top, 0px) / ${l.cssPerLp})`);
    // On *.netlify.app the free plan floats a "Powered by Netlify" badge in the bottom-right
    // corner (~52 CSS px with its margin): keep bottom buttons above it.
    const badge = location.hostname.endsWith('netlify.app') ? 52 : 0;
    this.root.style.setProperty('--safe-bottom', `calc((env(safe-area-inset-bottom, 0px) + ${badge}px) / ${l.cssPerLp})`);
  }

  /** Safe-area top inset in lp (for the WebGL HUD). */
  safeTopLp(): number {
    if (!this.safeProbe) {
      this.safeProbe = el('div', 'safe-probe', document.body);
    }
    const px = parseFloat(getComputedStyle(this.safeProbe).paddingTop) || 0;
    // The canvas may already sit below the notch (letterboxing): only the overlap matters.
    return Math.max(0, px - (this.layout?.top ?? 0)) / (this.layout?.cssPerLp || 1);
  }

  private safeProbe: HTMLDivElement | null = null;

  // -------------------------------------------------------------------------
  // Title
  // -------------------------------------------------------------------------

  showTitle(d: TitleData): void {
    const t = this.title;
    t.replaceChildren();
    t.hidden = false;
    this.logo = this.at(this.text(pt.title, 3, { maxChars: 20 }), 'center', 36);
    this.logo.classList.add('logo');
    t.appendChild(this.logo);

    const best = d.overallBest; // the assist best when assist mode is on
    if (best > 0) {
      const row = el('div', 'row');
      if (d.assist) row.appendChild(sized(iconCanvas('turtle'), 2));
      row.appendChild(this.text(`${d.assist ? pt.assistBest : pt.best} ${best}`, 2, { maxChars: 20 }));
      t.appendChild(this.at(row, 'center', TITLE_BEST_Y));
    }

    // The doves flap between the logo and the best score (drawn by the game, Game.render).
    // Menu: one button per row, all as wide as the widest (MULTIJOGADOR), well above the
    // settings and sound buttons in the bottom corners.
    const menu = el('div', 'menu stack', t);
    this.textButton(pt.singlePlayer, this.h.singlePlayer, menu, { scale: 2 });
    this.textButton(pt.multiplayer, this.h.multiplayer, menu, { scale: 2 });
    this.textButton(pt.teamsMode, this.h.teams, menu, { scale: 2 });
    this.at(menu, 'center', TITLE_MENU_Y);

    const settings = this.packButton('settings', 2, pt.a11y.settings, this.h.openSettings, t);
    settings.style.position = 'absolute';
    settings.style.left = '6px';
    settings.style.bottom = 'calc(6px + var(--safe-bottom))';
    const vol = this.packButton('volume', 2, pt.a11y.sound, this.h.toggleMute, t);
    vol.style.position = 'absolute';
    vol.style.right = '6px';
    vol.style.bottom = 'calc(6px + var(--safe-bottom))';
    vol.setAttribute('aria-pressed', String(!d.muted));
    if (d.muted) {
      const x = sized(iconCanvas('cross'), 2);
      x.classList.add('cross');
      vol.appendChild(x);
    }
  }

  /** Logo bob (2 lp), driven by the game loop. */
  bobLogo(offset: number): void {
    if (this.logo) this.logo.style.marginTop = `${offset}px`;
  }

  hideTitle(): void {
    this.title.hidden = true;
  }

  // -------------------------------------------------------------------------
  // Character pick (solo)
  // -------------------------------------------------------------------------

  /** The carousel: the character itself is drawn by the game (Game.render) at 2× on grass. */
  showCharSelect(d: CharSelectData): void {
    const t = this.charSelect;
    t.replaceChildren();
    t.hidden = false;
    t.appendChild(this.at(this.text(pt.pickCharacter, 2, { maxChars: 12 }), 'center', 16));

    // Character area: tapping the character = Play.
    const charHit = el('button', 'btn ghost', t);
    charHit.setAttribute('aria-label', pt.a11y.play);
    Object.assign(charHit.style, { width: '100px', height: '108px' });
    this.at(charHit, 'center', 78);
    charHit.addEventListener('pointerdown', (e) => e.stopPropagation());
    charHit.addEventListener('click', () => {
      this.h.uiTap();
      this.h.play();
    });

    const prev = this.packButton('previous', 2, pt.a11y.previous, this.h.prev, t);
    this.at(prev, 4, 128);
    const next = this.packButton('next', 2, pt.a11y.next, this.h.next, t);
    next.style.position = 'absolute';
    next.style.right = '4px';
    next.style.top = `${128 + this.layout.topExtra}px`;

    t.appendChild(this.at(this.text(d.name, 2), 'center', 222));
    if (d.charBest > 0 && !d.assist) t.appendChild(this.at(this.text(`${pt.best} ${d.charBest}`, 2), 'center', 242));

    const play = this.textButton(pt.play, this.h.play, t, { scale: 2, variant: 'go' });
    this.at(play, 'center', 266);

    // Extra lives for the run: VIDAS ◀ ♥ n ▶ (0 = one crash ends it).
    const lives = el('div', 'row lives-row', t);
    lives.appendChild(this.text(pt.lives, 1));
    const less = this.packButton('previous', 1, pt.a11y.livesDown, () => this.h.lives(-1), lives);
    less.disabled = d.lives <= 0;
    const count = el('div', 'row', lives);
    count.setAttribute('role', 'status');
    count.setAttribute('aria-label', pt.a11y.lives(d.lives));
    count.appendChild(sized(iconCanvas('heart'), 2));
    count.appendChild(this.text(String(d.lives), 2));
    const more = this.packButton('next', 1, pt.a11y.livesUp, () => this.h.lives(1), lives);
    more.disabled = d.lives >= MAX_SOLO_LIVES;
    this.at(lives, 'center', 304);

    const back = this.packButton('back', 2, pt.a11y.home, this.h.home, t);
    Object.assign(back.style, { position: 'absolute', left: '6px', bottom: 'calc(6px + var(--safe-bottom))' });
  }

  hideCharSelect(): void {
    this.charSelect.hidden = true;
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  showSettings(d: SettingsData): void {
    const s = this.settings;
    s.replaceChildren();
    s.hidden = false;
    const panel = el('div', 'panel settings', s);
    const top = Math.max(4, this.layout.topExtra - 24);
    panel.style.top = `calc(${top}px + var(--safe-top))`;
    panel.style.maxHeight = `calc(${this.layout.viewH - top - 4}px - var(--safe-top))`;
    const closeRow = el('div', 'close-row', panel);
    this.packButton('close', 2, pt.a11y.close, this.h.closeSettings, closeRow);
    const head = el('div', 'panel-head', panel);
    head.appendChild(this.text(pt.settings, 2, { maxChars: 13 }));

    // Volume: − / a 10-step bar / +.
    const vol = el('div', 'setting volume', panel);
    vol.setAttribute('role', 'group');
    vol.setAttribute('aria-label', `${pt.volume} ${d.volume * 10}%`);
    vol.appendChild(this.text(pt.volume, 2));
    const ctl = el('div', 'row', vol);
    this.button(iconCanvas('minus'), 2, pt.a11y.volumeDown, () => this.h.stepVolume(-1), ctl);
    const bar = el('div', 'vbar', ctl);
    for (let k = 0; k < VOLUME_STEPS; k++) el('span', k < d.volume ? 'on' : '', bar);
    this.button(iconCanvas('plus'), 2, pt.a11y.volumeUp, () => this.h.stepVolume(1), ctl);

    const rows: [SettingKey, string, boolean][] = [
      ['music', pt.music, d.music],
      ['sfx', pt.sfx, d.sfx],
      ...(d.showHaptics ? [['haptics', pt.haptics, d.haptics] as [SettingKey, string, boolean]] : []),
      ['reducedMotion', pt.reducedMotion, d.reducedMotion],
      ...(d.showAssist ? [['assist', pt.assist, d.assist] as [SettingKey, string, boolean]] : []),
      ['hazardOutline', pt.hazardOutline, d.hazardOutline],
    ];
    // Panel inner width minus padding, checkbox and gap, in 2× glyphs.
    const panelW = Math.min(this.layout.viewW - 8, 228);
    const maxChars = Math.floor((panelW - 52) / 16);
    for (const [key, label, on] of rows) {
      const b = el('button', 'setting', panel);
      b.type = 'button';
      b.setAttribute('role', 'switch');
      b.setAttribute('aria-checked', String(on));
      b.setAttribute('aria-label', label);
      b.appendChild(sized(iconCanvas(on ? 'checkOn' : 'checkOff'), 2));
      const lbl = this.text(label, 2, { maxChars });
      if (key === 'assist') {
        const row = el('div', 'row');
        row.appendChild(lbl);
        row.appendChild(sized(iconCanvas('turtle'), 1));
        b.appendChild(row);
      } else b.appendChild(lbl);
      b.addEventListener('pointerdown', (e) => e.stopPropagation());
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.h.uiTap();
        this.h.toggleSetting(key);
      });
    }
    const credits = el('div', 'credits', panel);
    for (const line of wrap(pt.credits, 22)) credits.appendChild(sized(this.font.canvas(line, { outline: true }), 1));
  }

  hideSettings(): void {
    this.settings.hidden = true;
  }

  /** The settings button at the top-left during a solo run, `y` lp from the play top (null hides it). */
  showRunSettings(y: number | null): void {
    const key = y === null ? '' : String(y);
    if (key === this.runSettingsKey) return;
    this.runSettingsKey = key;
    const g = this.runSettings;
    g.hidden = y === null;
    if (y === null) return g.replaceChildren();
    g.replaceChildren(this.at(this.packButton('settings', 1, pt.a11y.settings, this.h.openSettings, g), 4, y));
  }

  // -------------------------------------------------------------------------
  // Game Over
  // -------------------------------------------------------------------------

  showGameOver(d: GameOverData): void {
    const g = this.gameOver;
    g.replaceChildren();
    g.hidden = false;
    const panel = el('div', 'panel gameover', g);
    panel.style.bottom = `calc(${Math.max(8, this.layout.viewH - this.layout.topExtra - 352 + 8)}px + var(--safe-bottom))`;
    panel.appendChild(this.text(pt.gameOver, 2));
    panel.appendChild(this.text(pt.score, 2, { color: 'white' }));
    panel.appendChild(this.text(String(d.score), 3, { gold: d.newOverall || d.newChar }));

    const bestRow = el('div', 'row', panel);
    if (d.assist) bestRow.appendChild(sized(iconCanvas('turtle'), 2));
    bestRow.appendChild(this.text(`${d.assist ? pt.assistBest : pt.best} ${d.best}`, 2, { maxChars: 11 }));
    if (d.newOverall) {
      const tag = el('div', 'tag', bestRow);
      tag.appendChild(this.text(pt.newBest, 1, { outline: false, color: 'black' }));
    }

    const charRow = el('div', 'row char', panel);
    const pose = canvasFromFrame(d.dazed.frame);
    pose.classList.add('px');
    pose.style.width = `${d.dazed.wLp}px`;
    pose.style.height = `${d.dazed.hLp}px`;
    charRow.appendChild(pose);
    if (!d.assist) charRow.appendChild(this.text(`${pt.best} ${d.charBest}`, 2, { maxChars: 8 }));

    if (d.newOverall || d.newChar) {
      panel.appendChild(this.text(d.newOverall ? pt.newOverallBest : pt.newCharBest, 2, { gold: true, maxChars: 12 }));
    }
    if (d.lives) panel.appendChild(this.text(pt.livesNoRecord, 1, { maxChars: 26 }));

    const btns = el('div', 'row buttons', panel);
    this.packButton('back', 3, pt.a11y.home, this.h.home, btns);
    this.packButton('restart', 3, pt.a11y.restart, this.h.restart, btns);
    requestAnimationFrame(() => panel.classList.add('in'));
  }

  hideGameOver(): void {
    this.gameOver.hidden = true;
  }

  // -------------------------------------------------------------------------
  // Pause, rotate, tap icon, debug
  // -------------------------------------------------------------------------

  showPaused(countdown: number | null): void {
    const p = this.paused;
    p.replaceChildren();
    p.hidden = false;
    if (countdown === null) {
      const play = this.packButton('play', 4, pt.a11y.resume, this.h.resume, p);
      this.at(play, 'center', 150);
      p.appendChild(this.at(this.text(pt.paused, 2), 'center', 120));
    } else {
      p.appendChild(this.at(this.text(String(countdown), 4), 'center', 140));
    }
  }

  hidePaused(): void {
    this.paused.hidden = true;
  }

  private buildRotate(): void {
    this.rotate.appendChild(sized(iconCanvas('rotate'), 6));
    const label = document.createElement('div');
    this.rotate.appendChild(label);
    this.rotateLabel = label;
  }

  private rotateLabel!: HTMLElement;

  showRotate(on: boolean): void {
    if (on && !this.rotateLabel.firstChild) {
      this.rotateLabel.appendChild(sized(this.font.canvas(pt.rotate, { outline: true }), 3));
    }
    this.rotate.hidden = !on;
  }

  /** The pulsing finger icon under the character on the Ready screen (playfield coords). */
  showTap(on: boolean, x = 0, y = 0, scale = 1, alpha = 1): void {
    this.tap.hidden = !on;
    if (!on) return;
    Object.assign(this.tap.style, {
      left: `${x}px`,
      top: `${y + this.layout.topExtra}px`,
      transform: `translate(-50%, 0) scale(${scale})`,
      opacity: String(alpha),
    });
  }

  setDebug(text: string | null): void {
    this.debug.hidden = text === null;
    if (text !== null) this.debug.textContent = text;
  }
}

export function makeIcon(name: IconName, scale: number): HTMLCanvasElement {
  return sized(iconCanvas(name), scale);
}
