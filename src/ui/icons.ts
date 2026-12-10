/**
 * Small pixel icons the pack doesn't have (finger tap, turtle, checkbox, rotate phone, mute
 * cross), drawn from string art in the pack's style (dark outline #2A1D1A).
 */

const PALETTE: Record<string, string> = {
  '#': '#2A1D1A', // outline
  w: '#FFFFFF',
  s: '#DDEFFB', // light shade
  g: '#6CC33F', // green
  G: '#3E8F2A', // dark green
  y: '#F6C343', // gold
  r: '#D0583A', // red
  k: '#000000',
  b: '#4FA8E8', // sky
  p: '#F2B896', // skin
  P: '#D9906B', // skin shade
  n: '#211F30', // the pack buttons' outline
  R: '#E8303C', // heart red
  h: '#FFB3B3', // heart shine
};

export const ICONS = {
  finger: [
    '.....##.........',
    '....#pp#........',
    '....#pp#........',
    '....#pp#........',
    '....#pp###......',
    '....#pp#pp##....',
    '.##.#pp#pp#p#...',
    '#pp##pp#pp#p##..',
    '#ppp#ppppppp#p#.',
    '.#pppppppppppp#.',
    '.#pppppppppppp#.',
    '..#pppppppppPP#.',
    '..#ppppppppPP#..',
    '...#pppppppP#...',
    '...#wwwwwwww#...',
    '...##########...',
  ],
  turtle: [
    '....####......',
    '..##GgGg##....',
    '.#gGgggGgG#.##',
    '#gggGgggGgg##g#',
    '#GgggGgggGgg#gk#',
    '############gg#',
    '.#gg#...#gg###.',
    '.####...####...',
  ],
  checkOff: [
    '###########',
    '#wwwwwwwww#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wsssssssw#',
    '#wwwwwwwww#',
    '###########',
  ],
  checkOn: [
    '###########',
    '#wwwwwwwww#',
    '#wsssssss#G',
    '#wssssss#gG',
    '#w#ssss#gG#',
    '#G#ss#gG#w#',
    '#Gg##gG#sw#',
    '#wGggG#ssw#',
    '#ws#G#sssw#',
    '#wwwwwwwww#',
    '###########',
  ],
  rotate: [
    '....########....',
    '...#wwwwwwww#...',
    '...#w######w#...',
    '...#w#bbbb#w#...',
    '...#w#bbbb#w#...',
    '...#w#bbbb#w#...',
    '...#w#bbbb#w#..y',
    '...#w#bbbb#w#.yy',
    '...#w#bbbb#w#yyy',
    '...#w######w#.yy',
    '...#www##www#..y',
    '...#wwwwwwww#...',
    '....########....',
    'yyy.............',
    '.yyyyyyyyyyy....',
    '...........y....',
  ],
  cross: [
    'rr.....rr',
    'rrr...rrr',
    '.rrr.rrr.',
    '..rrrrr..',
    '...rrr...',
    '..rrrrr..',
    '.rrr.rrr.',
    'rrr...rrr',
    'rr.....rr',
  ],
  /** Room host (multiplayer lobby). */
  crown: [
    '#...#...#',
    '#y.#y#.y#',
    '#yy#y#yy#',
    '#yyyyyyy#',
    '#yryyyry#',
    '#########',
  ],
  /** Team rooms: the red and the blue team's shield (lobby rows, results chart). */
  teamRed: [
    '#######',
    '#hRRRR#',
    '#RRRRR#',
    '#RRRRR#',
    '.#RRR#.',
    '..#R#..',
    '...#...',
  ],
  teamBlue: [
    '#######',
    '#sbbbb#',
    '#bbbbb#',
    '#bbbbb#',
    '.#bbb#.',
    '..#b#..',
    '...#...',
  ],
  /** Ready (multiplayer lobby). */
  tick: [
    '.......##',
    '......#g#',
    '##...#g#.',
    '#g#.#g#..',
    '.#g#g#...',
    '..#g#....',
    '...#.....',
  ],
  /** Voice chat: the mic is muted (tap to talk), like the pack's 21 × 22 buttons. */
  micOff: [
    '.....................',
    '...nnnnnnnnnnnnnnn...',
    '..nwwwwwwwwwwwwwwwn..',
    '.nwwwwwwwwwwwwwwwwwn.',
    '.nwwrrwwwnnnwwwwwwwn.',
    '.nwwwrrwnnnnnwwwwwwn.',
    '.nwwwwrrnnnnnwwwwwwn.',
    '.nwwwwwrrnnnnwwwwwwn.',
    '.nwwwwnwrrnnnwnwwwwn.',
    '.nwwwwnwnrrnnwnwwwwn.',
    '.nwwwwnwwnrrwwnwwwwn.',
    '.nwwwwwnwwwrrnwwwwwn.',
    '.nwwwwwwnnnnrrwwwwwn.',
    '.nwwwwwwwwnwwrrwwwwn.',
    '.nwwwwwwwwnwwwrrwwwn.',
    '.nwwwwwnnnnnnnwrrwwn.',
    '.nwwwwwwwwwwwwwwrrwn.',
    '.nwwwwwwwwwwwwwwwwwn.',
    '.nnwwwwwwwwwwwwwwwnn.',
    '.nnnnnnnnnnnnnnnnnnn.',
    '..nnnnnnnnnnnnnnnnn..',
    '.....................',
  ],
  /** Voice chat: the mic is live (tap to mute). */
  micOn: [
    '.....................',
    '...nnnnnnnnnnnnnnn...',
    '..ngggggggggggggggn..',
    '.ngggggggggggggggggn.',
    '.ngggggggwwwgggggggn.',
    '.nggggggwwwwwggggggn.',
    '.nggggggwwwwwggggggn.',
    '.nggggggwwwwwggggggn.',
    '.nggggwgwwwwwgwggggn.',
    '.nggggwgwwwwwgwggggn.',
    '.nggggwggwwwggwggggn.',
    '.ngggggwgggggwgggggn.',
    '.nggggggwwwwwggggggn.',
    '.nggggggggwggggggggn.',
    '.nggggggggwggggggggn.',
    '.ngggggwwwwwwwgggggn.',
    '.ngggggggggggggggggn.',
    '.ngggggggggggggggggn.',
    '.nngggggggggggggggnn.',
    '.nnnnnnnnnnnnnnnnnnn.',
    '..nnnnnnnnnnnnnnnnn..',
    '.....................',
  ],
  /** Voice chat: this player's mic is live (player lists). */
  micSmall: [
    '.#####.',
    '.#www#.',
    '##www##',
    '#wwwww#',
    '##www##',
    '.##w##.',
    '.#www#.',
    '.#####.',
  ],
  /** Invite: share the room link (on the CONVIDAR button). */
  share: [
    '...###...',
    '..##w##..',
    '.##www##.',
    '.#w#w#w#.',
    '####w####',
    '#ww#w#ww#',
    '#w#####w#',
    '#w#####w#',
    '#wwwwwww#',
    '#########',
  ],
  /** Vaquinha: a life of the shared pool, 11 × 10. */
  heart: [
    '.###...###.',
    '#RRR#.#RRR#',
    '#RhRR#RRRR#',
    '#RhRRRRRRR#',
    '#RRRRRRRRR#',
    '.#RRRRRRR#.',
    '..#RRRRR#..',
    '...#RRR#...',
    '....#R#....',
    '.....#.....',
  ],
  /** Invite by WhatsApp: a white chat bubble (on the green button), 11 × 8. */
  chat: [
    '..#######..',
    '.#wwwwwww#.',
    '#wwwwwwwww#',
    '#ww#w#w#ww#',
    '#wwwwwwwww#',
    '.#wwwwwww#.',
    '.#w######..',
    '.##........',
  ],
  /** Volume down: a white plate like the pack buttons, 11 × 11. */
  minus: [
    '.nnnnnnnnn.',
    'nwwwwwwwwwn',
    'nwwwwwwwwwn',
    'nwwwwwwwwwn',
    'nwwwwwwwwwn',
    'nwwnnnnnwwn',
    'nwwwwwwwwwn',
    'nwwwwwwwwwn',
    'nsssssssssn',
    'nsssssssssn',
    '.nnnnnnnnn.',
  ],
  /** Volume up, 11 × 11. */
  plus: [
    '.nnnnnnnnn.',
    'nwwwwwwwwwn',
    'nwwwwwwwwwn',
    'nwwwwnwwwwn',
    'nwwwwnwwwwn',
    'nwwnnnnnwwn',
    'nwwwwnwwwwn',
    'nwwwwnwwwwn',
    'nsssssssssn',
    'nsssssssssn',
    '.nnnnnnnnn.',
  ],
} as const;

export type IconName = keyof typeof ICONS;

export function iconCanvas(name: IconName): HTMLCanvasElement {
  const rows = ICONS[name];
  const w = Math.max(...rows.map((r) => r.length));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = rows.length;
  const g = c.getContext('2d')!;
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const col = PALETTE[ch];
      if (!col) return;
      g.fillStyle = col;
      g.fillRect(x, y, 1, 1);
    });
  });
  return c;
}
