"""Build the pt-BR accented-capital strip that extends the Pixel Adventure bitmap font.

The pack font (Menu/Text/Text (White|Black) (8x10).png) has A-Z, 0-9 and . , : ? ! ( ) + -
but no accents. Its capitals are 6x8 px, 2 px strokes, occupying rows 1-8 of each 8x10 cell,
so there is no room for an accent inside the cell.

This script copies the base letters straight from the pack sheet (so they are pixel-identical)
and adds accents above / a cedilla below, in taller 8x14 cells:

    cell row 0-1   accent
    cell row 2     gap            (= base row 0)
    cell row 3-10  letter         (= base rows 1-8)
    cell row 11    blank          (= base row 9)
    cell row 12-13 cedilla tail   (Ç only)

Draw an accent glyph at (x, baseY - 2) to align it with base glyphs drawn at (x, baseY).

Usage:  python -I tools/make_accent_font.py [preview.png]
Writes  assets/pixel-adventure/Menu/Text/Text Accents (White|Black) (8x14).png
"""
import struct
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT_DIR = ROOT / 'assets' / 'pixel-adventure' / 'Menu' / 'Text'

BASE_ROWS = ['ABCDEFGHIJ', 'KLMNOPQRST', 'UVWXYZ', '0123456789', '.,:?!()+-']
CELL_W, BASE_H, CELL_H, OFFSET = 8, 10, 14, 2

# Accent marks, 2 rows x 8 px, drawn in cell rows 0-1.
ACCENTS = {
    'acute':      ['....##..',
                   '...##...'],
    'grave':      ['..##....',
                   '...##...'],
    'circumflex': ['...##...',
                   '.##..##.'],
    'tilde':      ['..##..#.',
                   '.#..##..'],
}
# Cedilla tail, 3 rows x 8 px, drawn in cell rows 11-13.
CEDILLA = ['...##...',
           '....##..',
           '..###...']

GLYPHS = [  # (char, base letter, mark)
    ('Á', 'A', 'acute'), ('À', 'A', 'grave'), ('Â', 'A', 'circumflex'), ('Ã', 'A', 'tilde'),
    ('É', 'E', 'acute'), ('Ê', 'E', 'circumflex'),
    ('Í', 'I', 'acute'),
    ('Ó', 'O', 'acute'), ('Ô', 'O', 'circumflex'), ('Õ', 'O', 'tilde'),
    ('Ú', 'U', 'acute'),
    ('Ç', 'C', 'cedilla'),
]
CHARS = ''.join(g[0] for g in GLYPHS)


def read_png(path):
    data = path.read_bytes()
    pos, idat = 8, b''
    while pos < len(data):
        length, ctype = struct.unpack('>I4s', data[pos:pos + 8])
        chunk = data[pos + 8:pos + 8 + length]
        pos += 12 + length
        if ctype == b'IHDR':
            w, h, depth, color = struct.unpack('>IIBB', chunk[:10])
            assert depth == 8 and color == 6, 'expected 8-bit RGBA'
        elif ctype == b'IDAT':
            idat += chunk
    raw, bpp, stride = zlib.decompress(idat), 4, w * 4
    rows, prev, i = [], bytearray(stride), 0
    for _ in range(h):
        f, line = raw[i], bytearray(raw[i + 1:i + 1 + stride])
        i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0
            b, c = prev[x], (prev[x - bpp] if x >= bpp else 0)
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        rows.append([tuple(line[x * 4:x * 4 + 4]) for x in range(w)])
        prev = line
    return rows


def write_png(path, px):
    h, w = len(px), len(px[0])
    raw = b''.join(b'\x00' + bytes(v for p in row for v in p) for row in px)

    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)

    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def base_cell(sheet, ch):
    for r, row in enumerate(BASE_ROWS):
        if ch in row:
            c = row.index(ch)
            return [[sheet[r * BASE_H + y][c * CELL_W + x][3] > 0 for x in range(CELL_W)] for y in range(BASE_H)]
    raise KeyError(ch)


def build_masks(sheet):
    masks = []
    for _, letter, mark in GLYPHS:
        m = [[False] * CELL_W for _ in range(CELL_H)]
        for y, row in enumerate(base_cell(sheet, letter)):
            m[y + OFFSET] = row[:]
        if mark == 'cedilla':
            for y, row in enumerate(CEDILLA):
                for x, p in enumerate(row):
                    m[11 + y][x] |= p == '#'
        else:
            for y, row in enumerate(ACCENTS[mark]):
                for x, p in enumerate(row):
                    m[y][x] |= p == '#'
        masks.append(m)
    return masks


def render(masks, color):
    clear = (0, 0, 0, 0)
    return [[color if masks[i][y][x] else clear for i in range(len(masks)) for x in range(CELL_W)]
            for y in range(CELL_H)]


def main():
    out = {}
    for name in ('White', 'Black'):
        sheet = read_png(TEXT_DIR / f'Text ({name}) (8x10).png')
        color = next(p for row in sheet for p in row if p[3] > 0)
        masks = build_masks(sheet)
        out[name] = (sheet, masks, color)
        write_png(TEXT_DIR / f'Text Accents ({name}) (8x14).png', render(masks, color))
    print('chars:', CHARS)

    if len(sys.argv) > 1:  # optional preview: sample pt-BR words, white on sky blue, 6x scale
        sheet, masks, white = out['White']
        black = out['Black'][2]
        words = ['É POMBA!', 'MÚSICA', 'VIBRAÇÃO', 'CONFIGURAÇÕES', 'CONTORNO NOS OBSTÁCULOS',
                 'ÁÀÂÃ ÉÊ Í ÓÔÕ Ú Ç', 'AAAA EE I OOO U C']
        line_h, scale, pad = CELL_H + 2, 6, 4
        W = max(len(w) for w in words) * CELL_W + pad * 2
        H = len(words) * line_h + pad * 2
        sky = (79, 168, 232, 255)
        img = [[sky] * W for _ in range(H)]
        for li, word in enumerate(words):
            by = pad + li * line_h + OFFSET  # base-cell top for this line
            for ci, ch in enumerate(word):
                x0 = pad + ci * CELL_W
                if ch == ' ':
                    continue
                if ch in CHARS:
                    m, y0 = masks[CHARS.index(ch)], by - OFFSET
                else:
                    m, y0 = base_cell(sheet, ch), by
                for y, row in enumerate(m):
                    for x, on in enumerate(row):
                        if on:
                            img[y0 + y + 1][x0 + x + 1] = black  # 1 px drop shadow
                for y, row in enumerate(m):
                    for x, on in enumerate(row):
                        if on:
                            img[y0 + y][x0 + x] = white
        big = [[p for p in row for _ in range(scale)] for row in img for _ in range(scale)]
        write_png(Path(sys.argv[1]), big)
        print('preview:', sys.argv[1])


if __name__ == '__main__':
    main()
