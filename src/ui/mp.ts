/**
 * Multiplayer screens (GDD §9): the room menu (name, create, join by code), the lobby
 * (code, players, chat, character, ready, start, kick), the countdown and the podium.
 * Built from the Ui building blocks, laid out in lp on the 384 lp play height (the `at`
 * helper adds topExtra). Screens with text fields are built once and then updated in parts,
 * so a room update never closes the phone keyboard or loses what is being typed.
 */
import type { BitmapFont } from '../render/font';
import type { ChatMsg, PlayerInfo, RankEntry } from '../net/protocol';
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
  backToRoom(): void;
}

export interface MenuData {
  name: string;
  code: string;
  busy: boolean;
  error: string | null;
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
}

export interface PodiumData {
  myId: string;
  ranking: RankEntry[];
  chat: ChatMsg[];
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
const PODIUM_CHAT_LINES = 3;
const PEDESTAL_W = 64;
const PEDESTAL_BOTTOM = 150;
const PEDESTALS = [
  { place: 1, h: 64, color: '#F6C343' },
  { place: 2, h: 50, color: '#C9D3DC' },
  { place: 3, h: 38, color: '#D08A4E' },
];

export class MpUi {
  private menu: HTMLDivElement;
  private lobby: HTMLDivElement;
  private countdown: HTMLDivElement;
  private podium: HTMLDivElement;
  private nameField: Field | null = null;
  private codeField: Field | null = null;
  private chatField: Field | null = null;
  private menuStatus: HTMLDivElement | null = null;
  private menuButtons: HTMLButtonElement[] = [];
  private lobbyParts: { list: HTMLDivElement; chat: HTMLDivElement; hint: HTMLDivElement; status: HTMLDivElement; buttons: HTMLDivElement } | null = null;
  private podiumChat: HTMLDivElement | null = null;
  private kickArmed: string | null = null;
  private last: LobbyData | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private ui: Ui,
    private font: BitmapFont,
    private h: MpHandlers,
  ) {
    this.menu = el('div', 'screen', ui.root);
    this.lobby = el('div', 'screen', ui.root);
    this.countdown = el('div', 'screen', ui.root);
    this.podium = el('div', 'screen', ui.root);
    for (const s of [this.menu, this.lobby, this.countdown, this.podium]) s.hidden = true;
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

  private chatInput(parent: HTMLElement, y: number): Field {
    const row = el('div', 'row chat-row', parent);
    const chars = Math.floor((this.ui.lay.viewW - 8 - 36) / 8);
    const f = this.field({
      chars, scale: 1, placeholder: pt.chatHint, value: '', aria: pt.chatHint,
      filter: (s) => filterTyping(s, CHAT_MAX),
      onEnter: () => this.sendChat(f),
    });
    row.appendChild(f.root);
    this.ui.packButton('next', 1, pt.a11y.send, () => this.sendChat(f), row);
    this.ui.at(row, 'center', y);
    return f;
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

    const create = this.ui.textButton(pt.createRoom, () => this.h.create(this.nameField!.get()), m);
    this.ui.at(create, 'center', 118);

    m.appendChild(this.ui.at(this.label(pt.roomCode), 'center', 168));
    const row = el('div', 'row', m);
    this.codeField = this.field({
      chars: CODE_LEN, scale: 2, placeholder: '', value: code, aria: pt.roomCode,
      filter: cleanCode,
      onEnter: () => this.h.join(this.nameField!.get(), this.codeField!.get()),
    });
    row.appendChild(this.codeField.root);
    const join = this.ui.textButton(pt.join, () => this.h.join(this.nameField!.get(), this.codeField!.get()), row);
    this.ui.at(row, 'center', 180);
    this.menuButtons = [create, join];

    this.menuStatus = el('div', 'status', m);
    this.ui.at(this.menuStatus, 'center', 228);
    const back = this.ui.packButton('back', 2, pt.a11y.home, this.h.back, m);
    Object.assign(back.style, { position: 'absolute', left: '6px', bottom: 'calc(6px + var(--safe-bottom))' });
    this.setMenuStatus(d.busy, d.error);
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

    const code = this.ui.textButton(`${pt.room} ${d.code}`, this.h.share, l, { aria: pt.a11y.share });
    code.classList.add('plain');
    this.ui.at(code, 'center', 2);
    const hint = el('div', 'hint', l);
    this.ui.at(hint, 'center', 27);

    const list = el('div', 'plist', l);
    this.ui.at(list, 'center', LIST_TOP);
    list.style.width = `${this.ui.lay.viewW - 8}px`;

    const chatTop = LIST_TOP + 10 * PROW_H + 4;
    const chat = el('div', '', l);
    this.ui.at(chat, 'center', chatTop);
    this.chatField = this.chatInput(l, chatTop + CHAT_LINES * ROW_H + 4);
    this.chatField.set(typed);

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

    this.lobbyParts = { list, chat, hint, status, buttons };
    this.showHint(pt.tapToShare);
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
      row.appendChild(this.label(q.name, 1, { gold: me }));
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

  /** A short message in the hint line under the code (e.g. "copied"), back to the hint after. */
  showHint(s: string, ms = 0): void {
    const hint = this.lobbyParts?.hint;
    if (!hint) return;
    hint.replaceChildren(this.label(s, 1, { gold: ms > 0 }));
    if (this.hintTimer) clearTimeout(this.hintTimer);
    if (ms > 0) this.hintTimer = setTimeout(() => this.showHint(pt.tapToShare), ms);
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
  // Podium
  // -------------------------------------------------------------------------

  showPodium(d: PodiumData): void {
    const g = this.podium;
    const typed = this.chatField?.get() ?? '';
    g.replaceChildren();
    g.hidden = false;
    g.appendChild(this.ui.at(this.label(pt.results, 2), 'center', 8));

    // Pedestals 2 | 1 | 3, each with the names of its place stacked above (ties share one; a
    // place nobody holds, such as 3rd with two players or 2nd after a tie for 1st, is left out).
    const viewW = this.ui.lay.viewW;
    const x0 = Math.round((viewW - (PEDESTAL_W * 3 + 8)) / 2);
    const slots = [PEDESTALS[1], PEDESTALS[0], PEDESTALS[2]];
    slots.forEach((ped, k) => {
      const names = d.ranking.filter((r) => r.place === ped.place);
      if (!names.length) return;
      const x = x0 + k * (PEDESTAL_W + 4);
      const top = PEDESTAL_BOTTOM - ped.h;
      const block = el('div', 'pedestal', g);
      Object.assign(block.style, { left: `${x}px`, width: `${PEDESTAL_W}px`, height: `${ped.h}px`, background: ped.color });
      this.ui.at(block, x, top);
      block.appendChild(this.label(String(ped.place), 2));
      const stack = el('div', 'names', g);
      for (const r of names) stack.appendChild(this.label(r.name, 1, { gold: r.id === d.myId }));
      Object.assign(stack.style, { left: `${x + PEDESTAL_W / 2}px`, transform: 'translateX(-50%)' });
      stack.style.position = 'absolute';
      stack.style.top = `${top - 2 - names.length * ROW_H + this.ui.lay.topExtra}px`;
    });

    // Everyone else, by place.
    const rest = el('div', 'rest', g);
    for (const r of d.ranking.filter((e) => e.place > 3).slice(0, 7)) {
      rest.appendChild(this.label(`${r.place}. ${r.name}`, 1, { gold: r.id === d.myId }));
    }
    this.ui.at(rest, 'center', PEDESTAL_BOTTOM + 6);

    this.podiumChat = el('div', '', g);
    this.ui.at(this.podiumChat, 'center', 246);
    this.chatField = this.chatInput(g, 246 + PODIUM_CHAT_LINES * ROW_H + 2);
    this.chatField.set(typed);
    this.updatePodiumChat(d.chat, d.myId);

    const back = this.ui.textButton(pt.backToRoom, this.h.backToRoom, g, { variant: 'go' });
    Object.assign(back.style, { position: 'absolute', left: '50%', transform: 'translateX(-50%)', bottom: 'calc(6px + var(--safe-bottom))' });
  }

  updatePodiumChat(chat: ChatMsg[], myId: string): void {
    if (!this.podiumChat || this.podium.hidden) return;
    this.podiumChat.replaceChildren(this.chatLines(chat, myId, PODIUM_CHAT_LINES));
  }

  hidePodium(): void {
    this.podium.hidden = true;
    this.chatField?.input.blur();
  }

  hideAll(): void {
    this.hideMenu();
    this.hideLobby();
    this.hidePodium();
    this.showCountdown(null);
  }
}

/** Where the lobby draws your character (feet line, lp on the 384 lp play height). */
export const LOBBY_CHAR_FEET = 316;
