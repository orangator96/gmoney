"""Build the gmoney wordmark as SVG paths: a constructed "g" (the logo's shape at the font's weight) + Nunito ExtraBold "money".

Outlined so it looks the same on every device, with no font loading. Nunito is SIL OFL 1.1.
Usage (font from the @fontsource/nunito npm package, files/nunito-latin-800-normal.woff; needs fonttools):
  python3 scripts/brand/wordmark.py <nunito-800.woff> <x-center> <baseline> <font-size>
splash.svg uses 400 360 88; loading.svg uses 400 350 88. Paste the output in place of the old wordmark group.
"""
import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

W = 151           # Nunito ExtraBold stem width, font units
TRACK = -14       # tighter tracking, as the old letter-spacing="-1" at 76px

def g_paths():
    # font units, y up, baseline 0; mirrors logo.svg: bowl circle, stem on the bowl's right edge, curved tail
    cx, cy, r = 290, 245, 256 - W / 2
    sx = cx + r
    gap = 0.12 * 512   # loop-to-tail gap, 12% of the loop's height, the same proportion as logo.svg and favicon.svg
    ty = -11 - gap - W / 2  # tail centerline
    bowl = f'<circle cx="{cx}" cy="{cy}" r="{r:.1f}"/>'
    stem = (f'<path d="M{sx:.1f} 420 V{ty+185:.1f} C{sx:.1f} {ty+67:.1f} {sx-84:.1f} {ty:.1f} {sx-202:.1f} {ty:.1f} '
            f'H{sx-320:.1f}"/>')
    return bowl, stem, 615

def wordmark(font_path, x_center, baseline, size, g_fill, money_fill):
    f = TTFont(font_path); gs = f.getGlyphSet(); cmap = f.getBestCmap(); hmtx = f['hmtx']
    bowl, stem, g_adv = g_paths()
    advs = [g_adv] + [hmtx[cmap[ord(c)]][0] for c in "money"]
    total = sum(advs) + TRACK * 5
    s = size / 1000
    x0 = x_center - total * s / 2
    out = [f'<g transform="translate({x0:.2f} {baseline}) scale({s} {-s})">',
           f'  <g fill="none" stroke="{g_fill}" stroke-width="{W}" stroke-linecap="round">{bowl}{stem}</g>']
    x = g_adv + TRACK
    for c in "money":
        n = cmap[ord(c)]; pen = SVGPathPen(gs)
        gs[n].draw(TransformPen(pen, (1, 0, 0, 1, x, 0)))
        out.append(f'  <path fill="{money_fill}" d="{pen.getCommands()}"/>')
        x += hmtx[n][0] + TRACK
    out.append('</g>')
    return "\n  ".join(out)

if __name__ == "__main__":
    font, x, base, size = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4])
    print(f'<!-- wordmark: constructed "g" + Nunito ExtraBold "money" (SIL OFL 1.1), outlined -->')
    print("  " + wordmark(font, x, base, size, "#f3ead2", "#e3b341"))
