"""Regenerate logo-data.js from logo.svg: one path + baseline origin per glyph.
Run from the knoway/ folder:  python3 tools/extract-logo.py"""
import json, re

svg = open('logo.svg').read()
outer = [(m.start(), float(m.group(1)), float(m.group(2)))
         for m in re.finditer(r'matrix\(1, 0, 0, 1, ([\d.]+), ([\d.]+)\)', svg)]
glyphs = []
for m in re.finditer(r'<g transform="translate\(([-\d.]+), ([-\d.]+)\)"><g><path d="([^"]+)"', svg):
    ox, oy = [o for o in outer if o[0] < m.start()][-1][1:]
    glyphs.append({'ox': round(ox + float(m.group(1)), 4), 'oy': round(oy + float(m.group(2)), 4),
                   'd': re.sub(r'\s+', ' ', m.group(3)).strip()})
# Document order in logo.svg: k, n, o, w, a, y, (, )
data = dict(zip(['k', 'n', 'o', 'w', 'a', 'y', 'p1', 'p2'], glyphs))
with open('logo-data.js', 'w') as f:
    f.write('/* Generated from logo.svg by tools/extract-logo.py. Units: logo.svg viewBox (810 wide). */\n')
    f.write('window.KNOWAY_LOGO = ' + json.dumps(data, indent=1) + ';\n')
print('wrote', len(data), 'glyphs')
