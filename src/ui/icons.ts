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
