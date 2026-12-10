/**
 * Multiplayer screens (GDD §9): the room menu (name, create, join by code), the lobby
 * (code and invite, players, chat, character, ready, start, kick), the countdown, the spectate bar, and
 * the results (a bar chart revealed from last place, the winner, then the play-again vote with
 * your character and ◀ ▶ at the top to change it for the next race).
 * Built from the Ui building blocks, laid out in lp on the 384 lp play height (the `at`
 * helper adds topExtra). Screens with text fields are built once and then updated in parts,
 * so a room update never closes the phone keyboard or loses what is being typed. The voice-chat
 * mic button sits in the chat row (lobby, results) and in the top-left corner during a race.
 */
import type { BitmapFont } from '../render/font';
import { MODES, type ChatMsg, type Mode, type PlayerInfo, type RankEntry } from '../net/protocol';
import { CHAT_MAX, cleanCode, CODE_LEN, filterTyping, NAME_MAX } from '../net/text';
import { pt } from '../strings';
import { iconCanvas } from './icons';
import { el, sized, wrap, type Ui } from './ui';

export interface MpHandlers {
  back(): void;
  create(name: string): void;
  join(name: string, code: string): void;
  leave(): void;
  prev(): void;
  next(): void;
  toggleReady(): void;
  start(): void;
  kick(id: string): void;
  chat(text: string): void;
  share(): void;
  playAgain(): void;
  watchPrev(): void;
  watchNext(): void;
  toggleMic(): void;
  /** Room menu: the mode for rooms you create. */
  setMode(mode: Mode): void;
}

export interface MenuData {
  name: string;
  code: string;
  busy: boolean;
  error: string | null;
  mode: Mode;
}

export interface LobbyData {
  code: string;
  myId: string;
  players: PlayerInfo[];
  isHost: boolean;
  canStart: boolean;
  ready: boolean;
  chat: ChatMsg[];
  characterName(id: string): string;
  /** Your character (the local selection, ahead of the server's echo). */
  myCharacter: string;
  micOn: boolean;
  mode: Mode;
}

export interface ResultsData {
  myId: string;
  ranking: RankEntry[];
  /** The room's players now: vote checks, and the ones not in the ranking listed below it. */
  players: PlayerInfo[];
  chat: ChatMsg[];
  voted: boolean;
  status: string | null;
  /** Your character's name (shown at the top with the vote). */
  characterName: string;
  micOn: boolean;
  mode: Mode;
}

/** How much of the results is on screen. */
export interface RevealState {
  /** Chart rows shown, counted from the last place up. */
  rows: number;
  winner: boolean;
  vote: boolean;
}

interface Field {
  root: HTMLDivElement;
  input: HTMLInputElement;
  get(): string;
  set(v: string): void;
}

const LIST_TOP = 42;
/** Player-list row height (lp). */
const PROW_H = 13;
/** Chat and list line height (lp). */
const ROW_H = 12;
const CHAT_LINES = 5;
const RESULTS_CHAT_LINES = 2;
/** Where the results screen draws the winner (feet line, lp on the 384 lp play height). */
export const RESULTS_CHAR_FEET = 104;
/** Results layout (lp on the 384 lp play height). */
const WINNER_NAME_Y = 26;
const WINNER_SCORE_Y = RESULTS_CHAR_FEET + 4;
const CHART_TOP = 124;
const CHART_ROW = 12;
const CHART_NAME_W = 82;
const CHART_SCORE_W = 26;
const STATUS_Y = 248;
const RESULTS_CHAT_Y = 260;
/** Vaquinha results: the lives-used column (cow + count). */
const LIVES_W = 26;
/** Vaquinha results: the status and chat sit lower, under the two award lines. */
const VQ_STATUS_Y = 272;
const VQ_CHAT_Y = 284;
const BAR_GOLD = '#F6C343';
const BAR_BLUE = '#5FB6E6';

export class MpUi {
  private menu: HTMLDivElement;
  private lobby: HTMLDivElement;
  private countdown: HTMLDivElement;
  private results: HTMLDivElement;
  private spectate: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private spectateKey = '';
  private nameField: Field | null = null;
  private codeField: Field | null = null;
  private chatField: Field | null = null;
  private menuStatus: HTMLDivElement | null = null;
  private menuButtons: HTMLButtonElement[] = [];
  private lobbyParts: {
    list: HTMLDivElement; chat: HTMLDivElement; invite: HTMLButtonElement; charName: HTMLDivElement; status: HTMLDivElement;
    buttons: HTMLDivElement; mic: HTMLSpanElement;
  } | null = null;
  private micRace: HTMLDivElement;
  private micRaceKey = '';
  private poolEl: HTMLDivElement;
  private poolKey = '';
  private modeButtons = new Map<Mode, HTMLButtonElement>();
  private modeHint: HTMLDivElement | null = null;
  private inviteTimer: ReturnType<typeof setTimeout> | null = null;
  private resultsParts: {
    rows: { el: HTMLDivElement; id: string; slot: HTMLSpanElement; mic: HTMLSpanElement; bar: HTMLDivElement | null; w: number }[];
    winner: HTMLDivElement; chart: HTMLDivElement; others: HTMLDivElement; vote: HTMLDivElement; status: HTMLDivElement;
    chat: HTMLDivElement; buttons: HTMLDivElement; myName: HTMLDivElement; mic: HTMLSpanElement;
    /** Vaquinha: the two award lines (shown with the winner). */
    awards: HTMLDivElement | null;
  } | null = null;
  private lastResults: ResultsData | null = null;
  private kickArmed: string | null = null;
  private last: LobbyData | null = null;

  constructor(
    private ui: Ui,
    private font: BitmapFont,
    private h: MpHandlers,
  ) {
    this.menu = el('div', 'screen', ui.root);
    this.lobby = el('div', 'screen', ui.root);
    this.countdown = el('div', 'screen', ui.root);
    this.results = el('div', 'screen', ui.root);
    this.spectate = el('div', 'screen', ui.root);
    this.micRace = el('div', 'screen', ui.root);
    this.poolEl = el('div', 'screen', ui.root);
    this.toastEl = el('div', 'screen', ui.root);
    for (const s of [this.menu, this.lobby, this.countdown, this.results, this.spectate, this.micRace, this.poolEl, this.toastEl]) s.hidden = true;
  }

  // -------------------------------------------------------------------------
  // Building blocks
  // -------------------------------------------------------------------------

  /**
   * A text field: a real <input> (for the phone keyboard), invisible, over a bitmap rendering
   * of its value. Typing is filtered to the font as you go.
   */
  private field(o: { chars: number; scale: number; placeholder: string; value: string; filter: (s: string) => string; aria: string; onEnter?: () => void }): Field {
    const root = el('div', 'field');
    const view = el('div', 'field-view', root);
    const input = el('input', '', root);
    input.type = 'text';
    input.value = o.value;
    input.setAttribute('aria-label', o.aria);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'characters');
    input.setAttribute('autocorrect', 'off');
    input.enterKeyHint = o.onEnter ? 'send' : 'done';
    root.style.width = `${o.chars * 8 * o.scale + 8 + 2 * o.scale}px`;
    root.style.height = `${14 * o.scale + 6}px`;
    const render = () => {
      const v = input.value;
      const c = sized(this.font.canvas(v || o.placeholder, { outline: true }), o.scale);
      if (!v) c.classList.add('placeholder');
      const caret = el('span', 'caret');
      caret.style.width = `${2 * o.scale}px`;
      caret.style.height = `${10 * o.scale}px`;
      view.replaceChildren(c, caret);
      // The caret sits after the text (or at the start of an empty field).
      caret.style.left = `${v ? this.font.width(v) * o.scale + o.scale + 4 : 4}px`;
    };
    input.addEventListener('input', () => {
      const f = o.filter(input.value);
      if (f !== input.value) input.value = f;
      render();
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        o.onEnter?.();
      }
    });
    for (const ev of ['pointerdown', 'click'] as const) root.addEventListener(ev, (e) => e.stopPropagation());
    render();
    return { root, input, get: () => input.value, set: (v: string) => { input.value = v; render(); } };
  }

  private label(s: string, scale = 1, o: { gold?: boolean; maxChars?: number } = {}): HTMLDivElement {
    return this.ui.text(s, scale, { gold: o.gold, maxChars: o.maxChars ?? 40 });
  }

  private chatLines(chat: ChatMsg[], myId: string, lines: number): HTMLDivElement {
    const box = el('div', 'chat-log');
    const maxChars = Math.floor((this.ui.lay.viewW - 12) / 8);
    const out: { text: string; mine: boolean }[] = [];
    for (const m of chat) for (const line of wrap(`${m.name}: ${m.text}`, maxChars)) out.push({ text: line, mine: m.from === myId });
    for (const l of out.slice(-lines)) box.appendChild(this.label(l.text, 1, { gold: l.mine }));
    box.style.height = `${lines * ROW_H}px`;
    box.style.width = `${this.ui.lay.viewW - 12}px`;
    return box;
  }

  /** The chat row: text field, send, and the voice-chat mic button (in the returned slot). */
  private chatInput(parent: HTMLElement, y: number): { field: Field; mic: HTMLSpanElement } {
    const row = el('div', 'row chat-row', parent);
    const chars = Math.floor((this.ui.lay.viewW - 8 - 60) / 8);
    const f = this.field({
      chars, scale: 1, placeholder: pt.chatHint, value: '', aria: pt.chatHint,
      filter: (s) => filterTyping(s, CHAT_MAX),
      onEnter: () => this.sendChat(f),
    });
    row.appendChild(f.root);
    this.ui.packButton('next', 1, pt.a11y.send, () => this.sendChat(f), row);
    const mic = el('span', 'row', row);
    this.ui.at(row, 'center', y);
    return { field: f, mic };
  }

  /** Fills a slot with the mic button: green when live, crossed out when muted. */
  private micButton(slot: HTMLElement, on: boolean): void {
    slot.replaceChildren();
    const b = this.ui.button(iconCanvas(on ? 'micOn' : 'micOff'), 1, on ? pt.a11y.micOn : pt.a11y.micOff, this.h.toggleMic, slot);
    b.setAttribute('aria-pressed', String(on));
  }

  /** A name followed by the small mic icon when that player's mic is live. */
  private nameWithMic(parent: HTMLElement, name: string, gold: boolean, mic: boolean): HTMLSpanElement {
    const box = el('span', 'row name-mic', parent);
    box.appendChild(this.label(name, 1, { gold }));
    const m = el('span', 'row', box);
    if (mic) m.appendChild(sized(iconCanvas('micSmall'), 1));
    return m;
  }

  private sendChat(f: Field): void {
    const text = f.get().trim();
    if (!text) return;
    this.h.chat(text);
    f.set('');
  }

  // -------------------------------------------------------------------------
  // Room menu: name, create, join by code
  // -------------------------------------------------------------------------

  showMenu(d: MenuData): void {
    const m = this.menu;
    // Keep typed values across rebuilds (layout changes).
    const name = this.nameField?.get() ?? d.name;
    const code = this.codeField?.get() ?? d.code;
    m.replaceChildren();
    m.hidden = false;
    m.appendChild(this.ui.at(this.label(pt.multiplayer, 2), 'center', 26));

    m.appendChild(this.ui.at(this.label(pt.yourName), 'center', 62));
    this.nameField = this.field({
      chars: NAME_MAX, scale: 2, placeholder: '', value: name, aria: pt.yourName,
      filter: (s) => filterTyping(s, NAME_MAX).replace(/^ +/, ''),
    });
    m.appendChild(this.ui.at(this.nameField.root, 'center', 74));

    // The mode for a new room: NORMAL or VAQUINHA (shared lives), the picked one in green.
    const modes = el('div', 'row', m);
    this.ui.at(modes, 'center', 116);
    modes.appendChild(this.label(pt.mode, 1));
    this.modeButtons.clear();
    for (const mode of MODES) {
      const b = this.ui.textButton(pt.modes[mode], () => this.h.setMode(mode), modes, { scale: 1 });
      this.modeButtons.set(mode, b);
    }
    this.modeHint = el('div', 'status', m);
    this.ui.at(this.modeHint, 'center', 140);
    this.setMenuMode(d.mode);

    const create = this.ui.textButton(pt.createRoom, () => this.h.create(this.nameField!.get()), m);
    this.ui.at(create, 'center', 156);

    m.appendChild(this.ui.at(this.label(pt.roomCode), 'center', 204));
    const row = el('div', 'row', m);
    this.codeField = this.field({
      chars: CODE_LEN, scale: 2, placeholder: '', value: code, aria: pt.roomCode,
      filter: cleanCode,
      onEnter: () => this.h.join(this.nameField!.get(), this.codeField!.get()),
    });
    row.appendChild(this.codeField.root);
    const join = this.ui.textButton(pt.join, () => this.h.join(this.nameField!.get(), this.codeField!.get()), row);
    this.ui.at(row, 'center', 216);
    this.menuButtons = [create, join];

    this.menuStatus = el('div', 'status', m);
    this.ui.at(this.menuStatus, 'center', 262);
    const back = this.ui.packButton('back', 2, pt.a11y.home, this.h.back, m);
    Object.assign(back.style, { position: 'absolute', left: '6px', bottom: 'calc(6px + var(--safe-bottom))' });
    this.setMenuStatus(d.busy, d.error);
  }

  /** Marks the picked mode (green, pressed) and explains Vaquinha under it. */
  setMenuMode(mode: Mode): void {
    for (const [m, b] of this.modeButtons) {
      b.classList.toggle('go', m === mode);
      b.setAttribute('aria-pressed', String(m === mode));
    }
    this.modeHint?.replaceChildren(...(mode === 'vaquinha' ? [this.label(pt.vaquinha.hint, 1, { gold: true })] : []));
  }

  setMenuStatus(busy: boolean, error: string | null): void {
    if (!this.menuStatus) return;
    for (const b of this.menuButtons) b.disabled = busy;
    this.menuStatus.replaceChildren();
    const msg = busy ? pt.connecting : error;
    if (msg) this.menuStatus.appendChild(this.label(msg, 1, { gold: !busy, maxChars: 26 }));
  }

  hideMenu(): void {
    this.menu.hidden = true;
    this.nameField?.input.blur();
    this.codeField?.input.blur();
  }

  // -------------------------------------------------------------------------
  // Lobby
  // -------------------------------------------------------------------------

  /** Builds the lobby (call again after a layout change); updates go through updateLobby. */
  showLobby(d: LobbyData): void {
    const l = this.lobby;
    const typed = this.chatField?.get() ?? '';
    l.replaceChildren();
    l.hidden = false;
    this.kickArmed = null;

    // Top: the room code (a label, big and gold for people typing it in) and the invite button.
    const top = el('div', 'row lobby-top', l);
    Object.assign(top.style, { position: 'absolute', left: '6px', right: '6px', top: `${4 + this.ui.lay.topExtra}px` });
    const code = el('div', 'room-code', top);
    code.setAttribute('aria-label', `${pt.room} ${d.code}`);
    // The text canvases have room above for accents and below for the outline: trim it.
    const roomLabel = d.mode === 'vaquinha' ? `${pt.room} - ${pt.modes.vaquinha}` : pt.room;
    code.appendChild(this.label(roomLabel, 1)).style.margin = '-2px 0 -3px';
    code.appendChild(this.label(d.code, 2, { gold: true })).style.margin = '-4px 0 -6px';
    const invite = this.ui.textButton(pt.invite, this.h.share, top, { scale: 1, variant: 'share', aria: pt.a11y.invite });
    invite.prepend(sized(iconCanvas('share'), 1));

    const list = el('div', 'plist', l);
    this.ui.at(list, 'center', LIST_TOP);
    list.style.width = `${this.ui.lay.viewW - 8}px`;

    const chatTop = LIST_TOP + 10 * PROW_H + 4;
    const chat = el('div', '', l);
    this.ui.at(chat, 'center', chatTop);
    const chatIn = this.chatInput(l, chatTop + CHAT_LINES * ROW_H + 4);
    this.chatField = chatIn.field;
    this.chatField.set(typed);

    // Your character's name, under the chat box and above the character.
    const charName = el('div', 'status', l);
    this.ui.at(charName, 'center', LOBBY_NAME_Y);

    // Character carousel (the character itself is drawn by the game, feet at LOBBY_CHAR_FEET).
    const prev = this.ui.packButton('previous', 1, pt.a11y.previous, this.h.prev, l);
    this.ui.at(prev, 34, LOBBY_CHAR_FEET - 40);
    const next = this.ui.packButton('next', 1, pt.a11y.next, this.h.next, l);
    Object.assign(next.style, { position: 'absolute', right: '34px', top: `${LOBBY_CHAR_FEET - 40 + this.ui.lay.topExtra}px` });

    const status = el('div', 'status', l);
    this.ui.at(status, 'center', LOBBY_CHAR_FEET + 4);

    // Leave, ready and (host) start along the bottom.
    const buttons = el('div', 'row bottom-row', l);
    Object.assign(buttons.style, { position: 'absolute', left: '4px', right: '4px', bottom: 'calc(4px + var(--safe-bottom))' });

    this.lobbyParts = { list, chat, invite, charName, status, buttons, mic: chatIn.mic };
    this.updateLobby(d);
  }

  updateLobby(d: LobbyData): void {
    this.last = d;
    const p = this.lobbyParts;
    if (!p || this.lobby.hidden) return;

    // Players: crown (host), name (gold = you), character, ready tick. The host taps a row to
    // arm "REMOVER", then taps again to remove that player.
    p.list.replaceChildren();
    if (this.kickArmed && !d.players.some((q) => q.id === this.kickArmed)) this.kickArmed = null;
    for (const q of d.players) {
      const row = el('button', 'prow', p.list);
      row.type = 'button';
      row.style.height = `${PROW_H}px`;
      const me = q.id === d.myId;
      const kickable = d.isHost && !me;
      row.setAttribute('aria-label', q.name);
      row.disabled = !kickable;
      const crown = el('span', 'slot', row);
      if (q.host) crown.appendChild(sized(iconCanvas('crown'), 1));
      this.nameWithMic(row, q.name, me, q.mic);
      const right = el('span', 'right', row);
      if (this.kickArmed === q.id) {
        row.classList.add('armed');
        right.appendChild(this.label(pt.kick));
      } else {
        right.appendChild(this.label(d.characterName(q.characterId)));
        const tick = el('span', 'slot', right);
        if (q.ready) tick.appendChild(sized(iconCanvas('tick'), 1));
      }
      if (kickable) {
        row.addEventListener('pointerdown', (e) => e.stopPropagation());
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.kickArmed === q.id) {
            this.kickArmed = null;
            this.h.kick(q.id);
          } else {
            this.kickArmed = q.id;
            if (this.last) this.updateLobby(this.last);
          }
        });
      }
    }

    p.chat.replaceChildren(this.chatLines(d.chat, d.myId, CHAT_LINES));
    p.charName.replaceChildren(this.label(d.characterName(d.myCharacter), 1, { gold: true }));
    this.micButton(p.mic, d.micOn);

    // Status and buttons.
    p.status.replaceChildren();
    const status = d.isHost
      ? d.players.length < 2 ? pt.needPlayers : d.canStart ? null : pt.waitingReady
      : d.players.every((q) => q.ready) ? pt.waitingHost : null;
    if (status) p.status.appendChild(this.label(status));
    p.buttons.replaceChildren();
    this.ui.packButton('back', 2, pt.a11y.leave, this.h.leave, p.buttons);
    const ready = this.ui.textButton(pt.ready, this.h.toggleReady, p.buttons, { scale: 1, variant: d.ready ? 'go' : undefined, aria: d.ready ? pt.notReady : pt.ready });
    ready.setAttribute('aria-pressed', String(d.ready));
    if (d.ready) ready.prepend(sized(iconCanvas('tick'), 1));
    if (d.isHost) this.ui.textButton(pt.start, this.h.start, p.buttons, { scale: 1, disabled: !d.canStart, variant: 'go' });
  }

  /** The invite button says "COPIADO!" with a tick for a moment (the link went to the clipboard). */
  showCopied(ms = 1500): void {
    const b = this.lobbyParts?.invite;
    if (!b) return;
    const set = (copied: boolean) => {
      b.replaceChildren(sized(iconCanvas(copied ? 'tick' : 'share'), 1), this.label(copied ? pt.copied : pt.invite, 1));
    };
    set(true);
    if (this.inviteTimer) clearTimeout(this.inviteTimer);
    this.inviteTimer = setTimeout(() => {
      if (this.lobbyParts?.invite === b) set(false);
    }, ms);
  }

  hideLobby(): void {
    this.lobby.hidden = true;
    this.chatField?.input.blur();
  }

  get lobbyVisible(): boolean {
    return !this.lobby.hidden;
  }

  // -------------------------------------------------------------------------
  // Countdown (5 → 1, then JÁ!)
  // -------------------------------------------------------------------------

  showCountdown(text: string | null): void {
    const c = this.countdown;
    c.hidden = text === null;
    if (text === null) return;
    if (c.dataset.text === text) return;
    c.dataset.text = text;
    c.replaceChildren(this.ui.at(this.ui.text(text, 4, { maxChars: 10 }), 'center', 120));
  }

  // -------------------------------------------------------------------------
  // Spectate bar (after your death, or all race long for a player waiting for the next round)
  // -------------------------------------------------------------------------

  /** Shows ◀ ASSISTINDO name ▶ at the bottom (null hides it); a spectator also gets "VOCÊ JOGA NA PRÓXIMA". */
  showSpectate(name: string | null, spectator: boolean): void {
    const key = name === null ? '' : `${name}|${spectator}`;
    if (key === this.spectateKey) return;
    this.spectateKey = key;
    const g = this.spectate;
    g.hidden = name === null;
    g.replaceChildren();
    if (name === null) return;
    const row = el('div', 'row spectate-row', g);
    Object.assign(row.style, { position: 'absolute', left: '4px', right: '4px', bottom: 'calc(6px + var(--safe-bottom))' });
    this.ui.packButton('previous', 2, pt.a11y.prevPlayer, this.h.watchPrev, row);
    const mid = el('div', 'spectate-name', row);
    mid.appendChild(this.label(pt.watching));
    mid.appendChild(this.label(name, 2, { gold: true }));
    this.ui.packButton('next', 2, pt.a11y.nextPlayer, this.h.watchNext, row);
    if (spectator) {
      const note = this.label(pt.nextRound);
      Object.assign(note.style, { position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(56px + var(--safe-bottom))' });
      g.appendChild(note);
    }
  }

  /** The mic button at the left during a race, `y` lp from the play top (null hides it). */
  showMicButton(on: boolean | null, y = 0): void {
    const key = on === null ? '' : `${on}|${y}`;
    if (key === this.micRaceKey) return;
    this.micRaceKey = key;
    const g = this.micRace;
    g.hidden = on === null;
    if (on === null) return g.replaceChildren();
    const slot = el('span', 'row');
    this.micButton(slot, on);
    g.replaceChildren(this.ui.at(slot, 4, y));
  }

  /**
   * Vaquinha: the shared pool at the right during a race, `y` lp from the play top: a cow and
   * the lives left, with a warning under it at 1 and at 0 (null hides it).
   */
  showPool(n: number | null, y = 0): void {
    const key = n === null ? '' : `${n}|${y}`;
    if (key === this.poolKey) return;
    this.poolKey = key;
    const g = this.poolEl;
    g.hidden = n === null;
    if (n === null) return g.replaceChildren();
    const box = el('div', 'pool');
    box.setAttribute('role', 'status');
    box.setAttribute('aria-label', `${pt.modes.vaquinha}: ${n} ${pt.vaquinha.lives}`);
    const row = el('div', 'row', box);
    row.appendChild(sized(iconCanvas('cow'), 2));
    row.appendChild(this.label(String(n), 2, { gold: n <= 1 }));
    if (n <= 1) {
      const warn = this.label(n === 0 ? pt.vaquinha.empty : pt.vaquinha.lastLife, 1, { gold: true });
      warn.classList.add('warn');
      box.appendChild(warn);
    }
    Object.assign(box.style, { position: 'absolute', right: '4px', top: `${y + this.ui.lay.topExtra}px` });
    g.replaceChildren(box);
  }

  /** Vaquinha: the pool counter jumps when a life is taken. */
  bumpPool(): void {
    const box = this.poolEl.firstElementChild as HTMLElement | null;
    if (!box) return;
    box.classList.remove('bump');
    void box.offsetWidth; // restart the animation
    box.classList.add('bump');
  }

  /** A one-line message for `ms`, `y` lp from the play top (e.g. "ANA ENTROU"). */
  toast(text: string, y: number, ms = 2500): void {
    const t = this.toastEl;
    t.hidden = false;
    t.replaceChildren(this.ui.at(this.label(text, 1, { gold: true, maxChars: 26 }), 'center', y));
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      t.hidden = true;
    }, ms);
  }

  // -------------------------------------------------------------------------
  // Results: bar chart, winner, play-again vote
  // -------------------------------------------------------------------------

  /** Builds the results screen (call again after a layout change); then setReveal / updateResults. */
  showResults(d: ResultsData, reveal: RevealState): void {
    const g = this.results;
    const typed = this.chatField?.get() ?? '';
    g.replaceChildren();
    g.hidden = false;
    g.appendChild(this.ui.at(this.label(pt.results, 2), 'center', 4));
    const viewW = this.ui.lay.viewW;

    // The winner (ties: every first place), above the avatar the game draws at RESULTS_CHAR_FEET.
    const first = d.ranking.filter((r) => r.place === 1);
    const winner = el('div', 'winner', g);
    const names = el('div', 'names', winner);
    this.ui.at(names, 'center', WINNER_NAME_Y);
    for (const r of first.slice(0, 3)) names.appendChild(this.label(r.name, first.length > 1 ? 1 : 2, { gold: true }));
    const score = first[0]?.score ?? 0;
    winner.appendChild(this.ui.at(this.label(`${score} ${pt.score}`, 1), 'center', WINNER_SCORE_Y));

    // The chart: place 1 on top; bars sized by score. Vaquinha adds the lives each player took.
    const vq = d.mode === 'vaquinha';
    const chart = el('div', 'chart', g);
    this.ui.at(chart, 'center', CHART_TOP);
    chart.style.width = `${viewW - 8}px`;
    const barMax = viewW - 8 - 9 - CHART_NAME_W - CHART_SCORE_W - 12 - (vq ? LIVES_W : 0);
    const max = Math.max(1, ...d.ranking.map((r) => r.score));
    const rows = d.ranking.map((r) => {
      const row = el('div', 'crow', chart);
      row.style.height = `${CHART_ROW}px`;
      const slot = el('span', 'slot', row);
      const name = el('span', 'cname', row);
      name.style.width = `${CHART_NAME_W}px`;
      const mic = this.nameWithMic(name, r.name, r.id === d.myId, false);
      const bar = el('div', 'bar', row);
      bar.style.background = r.place === 1 ? BAR_GOLD : BAR_BLUE;
      const w = Math.max(2, Math.round((r.score / max) * barMax));
      row.appendChild(this.label(String(r.score), 1));
      if (vq) {
        const lives = el('span', 'row lives', row);
        lives.style.width = `${LIVES_W}px`;
        lives.setAttribute('aria-label', `${r.lives ?? 0} ${pt.vaquinha.lives}`);
        lives.appendChild(sized(iconCanvas('cow'), 1));
        lives.appendChild(this.label(String(r.lives ?? 0), 1));
      }
      return { el: row, id: r.id, slot, mic, bar, w };
    });
    // Vaquinha: who took the fewest lives (the contributor) and the most (the drainer).
    const chartEnd = CHART_TOP + d.ranking.length * CHART_ROW;
    let awards: HTMLDivElement | null = null;
    if (vq && d.ranking.length) {
      awards = el('div', 'chart', g);
      this.ui.at(awards, 'center', chartEnd + 2);
      awards.style.width = `${viewW - 8}px`;
      const used = (r: RankEntry) => r.lives ?? 0;
      const min = Math.min(...d.ranking.map(used));
      const most = Math.max(...d.ranking.map(used));
      const names = (list: RankEntry[]) => list.slice(0, 2).map((r) => r.name).join(', ') + (list.length > 2 ? ` +${list.length - 2}` : '');
      const line = (label: string, value: string) => {
        const row = el('div', 'crow award', awards!);
        row.style.height = `${CHART_ROW}px`;
        row.appendChild(this.label(label, 1, { gold: true }));
        if (value) row.appendChild(this.label(value, 1, { maxChars: 15 }));
      };
      if (min === most) {
        line(pt.vaquinha.tie, `(${min})`);
      } else {
        line(pt.vaquinha.contributor, `${names(d.ranking.filter((r) => used(r) === min))} (${min})`);
        line(pt.vaquinha.drainer, `${names(d.ranking.filter((r) => used(r) === most))} (${most})`);
      }
    }
    // Everyone else in the room (joined mid-race or sat it out): names only, shown with the vote.
    const others = el('div', 'chart', g);
    this.ui.at(others, 'center', chartEnd + (awards ? 2 + 2 * CHART_ROW : 0));
    others.style.width = `${viewW - 8}px`;

    const vote = el('div', '', g);
    const status = el('div', 'status', vote);
    this.ui.at(status, 'center', vq ? VQ_STATUS_Y : STATUS_Y);
    const chatY = vq ? VQ_CHAT_Y : RESULTS_CHAT_Y;
    const chat = el('div', '', vote);
    this.ui.at(chat, 'center', chatY);
    const chatIn = this.chatInput(vote, chatY + RESULTS_CHAT_LINES * ROW_H + 2);
    this.chatField = chatIn.field;
    this.chatField.set(typed);
    const buttons = el('div', 'row bottom-row', vote);
    Object.assign(buttons.style, { position: 'absolute', left: '4px', right: '4px', bottom: 'calc(4px + var(--safe-bottom))' });

    // With the vote, the top shows your character for the next race (the game draws it at
    // RESULTS_CHAR_FEET, in the winner's place) between 2× ◀ ▶, with its name under it.
    vote.appendChild(this.ui.at(this.label(pt.yourCharacter, 1), 'center', WINNER_NAME_Y + 2));
    const prev = this.ui.packButton('previous', 2, pt.a11y.previous, this.h.prev, vote);
    this.ui.at(prev, 16, RESULTS_CHAR_FEET - 48);
    const next = this.ui.packButton('next', 2, pt.a11y.next, this.h.next, vote);
    Object.assign(next.style, { position: 'absolute', right: '16px', top: `${RESULTS_CHAR_FEET - 48 + this.ui.lay.topExtra}px` });
    const myName = el('div', 'status', vote);
    this.ui.at(myName, 'center', WINNER_SCORE_Y);

    this.resultsParts = { rows, winner, chart, others, vote, status, chat, buttons, myName, mic: chatIn.mic, awards };
    this.setReveal(reveal);
    this.updateResults(d);
  }

  /** Shows the chart rows from the last place up, then the winner, then the vote (your character replaces the winner at the top). */
  setReveal(r: RevealState): void {
    const p = this.resultsParts;
    if (!p) return;
    const n = p.rows.length;
    p.rows.forEach((row, k) => {
      const shown = n - k <= r.rows;
      row.el.style.visibility = shown ? 'visible' : 'hidden';
      if (row.bar) row.bar.style.width = `${shown ? row.w : 0}px`;
    });
    p.winner.hidden = !r.winner || r.vote;
    if (p.awards) p.awards.hidden = !r.winner;
    p.vote.hidden = !r.vote;
    p.others.hidden = !r.vote;
    if (!r.vote) this.chatField?.input.blur();
  }

  /** Refreshes the vote checks, the other players, the status, the chat and the vote button. */
  updateResults(d: ResultsData): void {
    this.lastResults = d;
    const p = this.resultsParts;
    if (!p || this.results.hidden) return;
    const byId = new Map(d.players.map((q) => [q.id, q]));
    for (const row of p.rows) {
      const q = byId.get(row.id);
      row.slot.replaceChildren();
      if (q?.ready) row.slot.appendChild(sized(iconCanvas('tick'), 1));
      row.mic.replaceChildren();
      if (q?.mic) row.mic.appendChild(sized(iconCanvas('micSmall'), 1));
      row.el.classList.toggle('gone', !q);
    }
    p.others.replaceChildren();
    for (const q of d.players.filter((x) => !d.ranking.some((r) => r.id === x.id))) {
      const row = el('div', 'crow', p.others);
      row.style.height = `${CHART_ROW}px`;
      const slot = el('span', 'slot', row);
      if (q.ready) slot.appendChild(sized(iconCanvas('tick'), 1));
      this.nameWithMic(row, q.name, q.id === d.myId, q.mic);
    }
    p.status.replaceChildren();
    if (d.status) p.status.appendChild(this.label(d.status, 1, { gold: true }));
    p.chat.replaceChildren(this.chatLines(d.chat, d.myId, RESULTS_CHAT_LINES));
    this.micButton(p.mic, d.micOn);
    p.buttons.replaceChildren();
    this.ui.packButton('back', 2, pt.a11y.leave, this.h.leave, p.buttons);
    const again = this.ui.textButton(pt.playAgain, this.h.playAgain, p.buttons, {
      scale: 1, variant: d.voted ? 'go' : undefined, aria: d.voted ? pt.a11y.notPlayAgain : pt.playAgain,
    });
    again.setAttribute('aria-pressed', String(d.voted));
    if (d.voted) again.prepend(sized(iconCanvas('tick'), 1));
    p.myName.replaceChildren(this.label(d.characterName, 1, { gold: true }));
  }

  /** Only the status line (the play-again countdown ticks every second). */
  setResultsStatus(status: string | null): void {
    const p = this.resultsParts;
    if (!p || !this.lastResults || this.lastResults.status === status) return;
    this.lastResults = { ...this.lastResults, status };
    p.status.replaceChildren();
    if (status) p.status.appendChild(this.label(status, 1, { gold: true }));
  }

  updateResultsChat(chat: ChatMsg[], myId: string): void {
    if (!this.resultsParts || this.results.hidden) return;
    this.resultsParts.chat.replaceChildren(this.chatLines(chat, myId, RESULTS_CHAT_LINES));
  }

  hideResults(): void {
    this.results.hidden = true;
    this.resultsParts = null;
    this.chatField?.input.blur();
  }

  hideAll(): void {
    this.hideMenu();
    this.hideLobby();
    this.hideResults();
    this.showSpectate(null, false);
    this.showMicButton(null);
    this.showPool(null);
    this.showCountdown(null);
    this.toastEl.hidden = true;
  }
}

/** Where the lobby draws your character (feet line, lp on the 384 lp play height). */
export const LOBBY_CHAR_FEET = 326;
/** Lobby: your character's name, under the chat box (which ends at 260) and above the character. */
const LOBBY_NAME_Y = 262;
