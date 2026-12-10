/**
 * Player-typed text (names, chat, room codes) filtered to what the bitmap font can draw
 * (GDD §9.1): A–Z, 0–9, `.,:?!()+-`, space and the pt-BR accented capitals. Shared by the
 * client (as you type) and the room server (never trust the client).
 */

export const NAME_MAX = 10;
export const CHAT_MAX = 80;
export const CODE_LEN = 5;
/** Room-code alphabet: no O/0 or I/1 to confuse. */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const FONT = new Set([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:?!()+- ÁÀÂÃÉÊÍÓÔÕÚÇ']);

/** Maps one character to a drawable one, or '' to drop it. */
function fold(ch: string): string {
  if (FONT.has(ch)) return ch;
  if (ch === '\t' || ch === '\n' || ch === ' ') return ' ';
  if (ch === '_' || ch === '–' || ch === '—') return '-';
  if (ch === ';') return ',';
  // Accented letters the font lacks (Ä, È, Ñ, …) fall back to their base letter.
  const base = ch.normalize('NFD')[0];
  return base && base !== ch && FONT.has(base) ? base : '';
}

/** Filters while typing: uppercase, drawable characters only, at most `max`. Keeps spaces as typed. */
export function filterTyping(s: string, max: number): string {
  let out = '';
  for (const ch of s.normalize('NFC').toUpperCase()) {
    const f = fold(ch);
    if (!f) continue;
    if ([...out].length >= max) break;
    out += f;
  }
  return out;
}

/** Final form: filtered, runs of spaces collapsed, trimmed. */
export function cleanText(s: string, max: number): string {
  return filterTyping(s.replace(/\s+/g, ' '), max * 2).replace(/ +/g, ' ').trim().slice(0, max).trim();
}

export function cleanName(s: string): string {
  return cleanText(s, NAME_MAX);
}

export function cleanChat(s: string): string {
  return cleanText(s, CHAT_MAX);
}

/** Room codes: uppercase, code alphabet only. */
export function cleanCode(s: string): string {
  let out = '';
  for (const ch of s.toUpperCase()) {
    if (CODE_ALPHABET.includes(ch)) out += ch;
    if (out.length >= CODE_LEN) break;
  }
  return out;
}

export function isCode(s: string): boolean {
  return s.length === CODE_LEN && cleanCode(s) === s;
}
