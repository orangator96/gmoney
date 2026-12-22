"""Sketches of the gmoney mascot, Glen the bookkeeper gator, in three poses (see docs/brand/mascot.md).

Usage: python3 scripts/brand/mascot.py [books|wave|doze ...]   -> docs/brand/mascot/<pose>.svg
       python3 scripts/brand/mascot.py --app                     -> apps/web/public/glen-*.svg (no background or caption)
These are sketches to brief an illustrator, not final art."""
import os, sys
OUT_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "docs", "brand", "mascot")
HIDE="#7fb563"; HIDE_D="#5f9450"; BELLY="#dce8ad"; LINE="#2a4f27"; GOLD="#e3b341"; GOLD_D="#b8862a"
CREAM="#f3ead2"; GREEN="#1f4d3f"
VEST="url(#argyle)"; SLEEVE="#ddd0ac"; CUFF="#cfc19a"; BUTTON="#7a4f22"; LEDGER="#7a4f22"; LEDGER_SPINE="#5c3a18"
def argyle(w, h, base, diamond, line, line_op, alt=None):
    alt_d = f'<path d="M0 {-h/2} L{w/2} 0 L0 {h/2} L{-w/2} 0 Z M{w} {-h/2} L{w*1.5} 0 L{w} {h/2} L{w/2} 0 Z M0 {h/2} L{w/2} {h} L0 {h*1.5} L{-w/2} {h} Z M{w} {h/2} L{w*1.5} {h} L{w} {h*1.5} L{w/2} {h} Z" fill="{alt}"/>' if alt else ''
    return (f'<pattern id="argyle" width="{w}" height="{h}" patternUnits="userSpaceOnUse" patternTransform="translate({164-w*0.45:.1f} 186) scale(0.9 1)"><rect width="{w}" height="{h}" fill="{base}"/>'
            f'<path d="M{w/2} 0 L{w} {h/2} L{w/2} {h} L0 {h/2} Z" fill="{diamond}"/>{alt_d}'
            f'<path d="M0 0 L{w} {h} M{w} 0 L0 {h}" stroke="{line}" stroke-width="1.2" stroke-opacity="{line_op}"/></pattern>')
ARGYLE = argyle(56, 72, "#e6dcc0", "#e3c26e", "#1f4d3f", .25)
OUT=2.5
SW='stroke="%s" stroke-width="%s" stroke-linejoin="round" stroke-linecap="round"' % (LINE, OUT)

def head(closed=False, look=(0, 0)):
    # three-quarter view; compact skull with two eye bumps, snout toward the viewer; shifted to sit centered over the body
    def eye(x,y,rx,ry):
        if closed:
            return f'<path d="M{x-rx} {y} C{x-rx/2} {y+6} {x+rx/2} {y+6} {x+rx} {y}" fill="none" stroke="{LINE}" stroke-width="4" stroke-linecap="round"/>'
        return (f'<ellipse cx="{x}" cy="{y}" rx="{rx}" ry="{ry}" fill="{GOLD}" stroke="{LINE}" stroke-width="3"/>'
                f'<g class="pupil"><ellipse cx="{x+1+look[0]}" cy="{y+look[1]}" rx="{rx*0.26:.1f}" ry="{ry*0.8:.1f}" fill="{GREEN}"/></g><circle cx="{x-rx*0.35:.1f}" cy="{y-ry*0.4:.1f}" r="2.3" fill="#fff8e6"/>')
    return f"""<g transform="translate(-16 4)">
  <!-- skull with eye bumps, a clear step down, then a long flat-topped snout ending in a broad rounded tip -->
  <path d="M108 150 C96 126 100 98 118 84 C122 70 132 62 144 62 C156 62 162 70 164 78 C168 68 178 64 188 66 C198 68 204 76 204 86
           C206 96 214 102 226 102 L258 103 C272 104 278 114 278 126 C278 140 268 150 252 152 C214 158 150 160 126 160 C114 158 110 154 108 150 Z" fill="{HIDE}" {SW}/>
  <!-- flat top of the snout, catching the light -->
  <path d="M168 110 C190 106 232 106 262 108 C270 112 270 120 262 124 C226 128 192 128 174 124 C166 120 164 114 168 110 Z" fill="#93c776"/>
  <g fill="{HIDE_D}" fill-opacity=".6"><ellipse cx="200" cy="115" rx="6" ry="2.4"/><ellipse cx="222" cy="115" rx="6" ry="2.4"/><ellipse cx="242" cy="115" rx="5" ry="2.2"/></g>
  <!-- pale lower jaw running parallel under the snout, the smile rising a little toward the tip -->
  <path d="M120 152 C160 156 222 154 274 140 C276 150 266 158 250 160 C204 166 146 168 126 165 C120 161 118 156 120 152 Z" fill="{BELLY}" {SW}/>
  <path d="M126 152 C166 155 226 153 274 140" fill="none" stroke="{LINE}" stroke-width="{OUT}" stroke-linecap="round"/>
  <path d="M126 152 C118 152 112 146 112 138" fill="none" stroke="{LINE}" stroke-width="{OUT+0.5}" stroke-linecap="round"/>
  <!-- nostril knob on top of the tip -->
  <ellipse cx="262" cy="110" rx="12" ry="7" fill="#9ccd7e"/>
  <path d="M250 109 C254 100 268 99 273 108" fill="none" stroke="{LINE}" stroke-width="{OUT}" stroke-linecap="round"/>
  <ellipse cx="257" cy="109" rx="3.2" ry="2.3" fill="{LINE}"/><ellipse cx="268" cy="110" rx="2.8" ry="2.1" fill="{LINE}"/>
  <g class="eyes">{eye(146, 96, 12, 11)}{eye(188, 95, 9, 9.5)}</g>
  <!-- bookkeeper's eyeshade: a band round the head over the eye bumps, and a short solid green bill above the eyes -->
  <path d="M110 96 C116 74 140 66 168 70 C186 64 206 66 214 80" fill="none" stroke="{GREEN}" stroke-width="8" stroke-linecap="round"/>
  <path d="M128 78 C150 66 196 64 222 76 C232 80 240 86 244 92 C218 86 178 84 132 88 Z" fill="#2f8a5e" {SW.replace(LINE, GREEN)}/>
  <path d="M132 88 C178 84 218 86 244 92" fill="none" stroke="{GOLD}" stroke-width="3" stroke-linecap="round"/>
</g>"""

SWEATER = "M128 165 C116 165 104 170 101 181 C93 200 97 222 99 240 C101 249 96 257 97 266 C102 280 120 286 152 286 C184 286 202 280 207 266 C208 257 203 249 205 240 C207 222 213 200 205 181 C200 170 190 165 178 165"
TORSO = "M104 182 C114 168 132 162 152 162 C174 162 192 168 202 182 C210 200 206 222 202 240 C200 252 210 274 206 292 C200 312 178 318 152 318 C126 318 104 312 98 292 C94 274 104 252 102 240 C98 222 94 200 104 182 Z"

def body(under=""):
    """Torso, legs and tail, turned a little toward the snout side (the far side is on the left), with soft shading,
    and the argyle sweater wrapping it."""
    return f'''
  <!-- thick tail with ridges, coming from behind on the far side -->
  <path d="M112 300 C70 316 40 330 22 352 C52 346 86 336 118 330 Z" fill="{HIDE}" {SW}/>
  <path d="M112 300 C70 316 40 330 22 352 C52 346 86 336 118 330 Z" fill="{LINE}" fill-opacity=".12"/>
  <g fill="{HIDE_D}" {SW}><path d="M44 336 l2 -12 l10 8 Z"/><path d="M62 326 l3 -13 l10 9 Z"/><path d="M82 317 l4 -13 l10 10 Z"/></g>
  <!-- far leg (left) a little smaller, higher and in shade; near leg (right) in front -->
  <path d="M114 300 C112 322 110 336 106 348 C100 352 96 358 102 360 H142 C146 354 140 350 138 346 C140 334 142 318 144 304 Z" fill="{HIDE}" {SW}/>
  <path d="M114 300 C112 322 110 336 106 348 C100 352 96 358 102 360 H142 C146 354 140 350 138 346 C140 334 142 318 144 304 Z" fill="{LINE}" fill-opacity=".14"/>
  <path d="M168 304 C170 320 174 338 172 352 C168 356 166 362 172 366 H218 C222 360 216 356 208 352 C202 338 200 320 198 300 Z" fill="{HIDE}" {SW}/>
  <g fill="none" stroke="{LINE}" stroke-width="2.2" stroke-linecap="round"><path d="M114 360 v-5 M126 360 v-5 M186 366 v-6 M200 366 v-6"/></g>
  <!-- body; ridged back on the far side -->
  <g fill="{HIDE_D}" {SW}><path d="M102 190 l-14 2 l10 11 Z"/><path d="M98 216 l-15 2 l11 12 Z"/><path d="M100 246 l-15 0 l10 12 Z"/><path d="M98 274 l-14 -2 l8 13 Z"/></g>
  <path d="{TORSO}" fill="{HIDE}" {SW}/>
  <path d="M134 184 C146 178 174 178 186 184 C194 206 190 226 188 240 C188 254 196 276 190 294 C182 304 140 304 130 294 C124 276 132 254 132 240 C130 226 126 206 134 184 Z" fill="{BELLY}"/>
  <g stroke="{HIDE_D}" stroke-width="2" stroke-opacity=".5" fill="none"><path d="M134 292 C150 298 172 298 188 292"/><path d="M132 304 C150 310 172 310 190 304"/></g>
  <path d="{TORSO}" fill="url(#turn)"/>
  {under}
  <!-- argyle sweater: its outline follows the body all the way round; V-neck and buttons on the turned front -->
  <path d="{SWEATER} L164 224 Z" fill="{VEST}" {SW}/>
  <path d="{SWEATER} L164 224 Z" fill="url(#turn)"/>
  <!-- the head's shadow across the neckline -->
  <g clip-path="url(#in-sweater)"><ellipse cx="160" cy="166" rx="58" ry="13" fill="{LINE}" fill-opacity=".16"/></g>
  <!-- ribbed hem curving round the bottom, a fold at each side of the waist -->
  <path d="M98 270 C110 278 128 281 152 281 C178 281 196 278 206 270 L207 266 C202 280 184 286 152 286 C120 286 102 280 97 266 Z" fill="#d8cca9" {SW}/>
  <g stroke="{LINE}" stroke-width="1.3" stroke-opacity=".35"><path d="M106 276 l1 7 M120 279 l0.5 6 M136 280 v6 M152 281 v5 M168 280 v6 M184 279 l-0.5 6 M198 276 l-1 7"/></g>
  <g fill="none" stroke="{LINE}" stroke-width="1.6" stroke-opacity=".4" stroke-linecap="round"><path d="M104 254 C110 258 112 264 110 268"/><path d="M200 252 C194 257 193 263 196 268"/></g>
  <path d="M164 224 V280" fill="none" stroke="{LINE}" stroke-width="1.8" stroke-opacity=".45"/>
  <g fill="{BUTTON}" stroke="{GOLD_D}" stroke-width="1.5"><circle cx="164" cy="236" r="4"/><circle cx="164" cy="252" r="4"/><circle cx="164" cy="268" r="4"/></g>
'''

MITTEN = "M-4 -8.5 C6 -13 18 -13 24 -8 C30 -3 30 3 24 8 C18 13 6 13 -4 8.5 Z"

def _arm_geom(shoulder, elbow, wrist, w0, w1, t0=0.0, t1=1.0):
    import math
    (x0,y0),(xe,ye),(x2,y2) = shoulder, elbow, wrist
    cx, cy = 2*xe - (x0+x2)/2, 2*ye - (y0+y2)/2
    left, right = [], []
    N = 28
    for i in range(N+1):
        t = t0 + (t1-t0)*i/N
        x = (1-t)**2*x0 + 2*(1-t)*t*cx + t*t*x2; y = (1-t)**2*y0 + 2*(1-t)*t*cy + t*t*y2
        dx = 2*(1-t)*(cx-x0) + 2*t*(x2-cx); dy = 2*(1-t)*(cy-y0) + 2*t*(y2-cy)
        L = math.hypot(dx, dy) or 1; nx, ny = -dy/L, dx/L
        w = w0 + (w1-w0)*t
        left.append((x+nx*w, y+ny*w)); right.append((x-nx*w, y-ny*w))
    return left, right

def _poly(pts): return " L".join(f"{x:.1f} {y:.1f}" for x, y in pts)

class arm:
    """A sweater sleeve from the shoulder seam to a ribbed cuff, with a green mitten hand coming out of the cuff
    (drawn over the cuff's end, so there is no gap at the wrist). .under is drawn before the sweater body, .over after it:
    the sleeve clipped to outside the body, then the forearm, cuff and hand unclipped."""
    def __init__(self, shoulder, elbow, wrist, ang, w0=14, w1=10, far=False, behind=False):
        self.behind = behind
        g = lambda t0, t1, d=0: _arm_geom(shoulder, elbow, wrist, w0+d, w1+d, t0, t1)
        L, R = g(0, 0.95)
        sleeve = f'<path d="M{_poly(L + R[::-1])} Z" fill="{SLEEVE}" {SW}/>'
        L2, R2 = g(0.5, 0.95)
        fore = (f'<path d="M{_poly(L2 + R2[::-1])} Z" fill="{SLEEVE}"/>'
                f'<path d="M{_poly(L2)}" fill="none" {SW}/><path d="M{_poly(R2)}" fill="none" {SW}/>')
        Lc, Rc = g(0.82, 0.97, 1.5)
        cuff = f'<path d="M{_poly(Lc + Rc[::-1])} Z" fill="{CUFF}" {SW}/>'
        ribs = ''.join(f'<path d="M{Lc[i][0]:.1f} {Lc[i][1]:.1f} L{Rc[i][0]:.1f} {Rc[i][1]:.1f}"/>' for i in range(4, len(Lc)-2, 6))
        cuff += f'<g stroke="{LINE}" stroke-width="1.2" stroke-opacity=".35">{ribs}</g>'
        ht = f'translate({wrist[0]} {wrist[1]}) rotate({ang})'
        hand = (f'<path d="{MITTEN}" transform="{ht}" fill="{HIDE}" {SW}/>'
                f'<g transform="{ht}"><path d="M15 -3.6 H25 M15 3.6 H25" stroke="{LINE}" stroke-width="2" stroke-linecap="round" stroke-opacity=".7"/>'
                f'<g fill="{LINE}"><circle cx="26.5" cy="-6.5" r="1.4"/><circle cx="28.6" cy="0" r="1.4"/><circle cx="26.5" cy="6.5" r="1.4"/></g></g>')
        # elbow folds: three short creases from the inside of the bend
        Lf, Rf = g(0.38, 0.62)
        folds = ''
        for i in (6, 13, 20):
            (lx, ly), (rx, ry) = Lf[i], Rf[i]
            folds += f'<path d="M{lx:.1f} {ly:.1f} Q{(lx*0.55+rx*0.45):.1f} {(ly*0.55+ry*0.45)+3:.1f} {(lx*0.4+rx*0.6):.1f} {(ly*0.4+ry*0.6):.1f}"/>'
        folds = f'<g fill="none" stroke="{LINE}" stroke-width="1.5" stroke-opacity=".4" stroke-linecap="round">{folds}</g>'
        shade = f'<path d="M{_poly(L + R[::-1])} Z" fill="{LINE}" fill-opacity=".14"/>' if far else ''
        shade2 = f'<path d="M{_poly(L2 + R2[::-1])} Z" fill="{LINE}" fill-opacity=".14"/>' if far else ''
        self.under = sleeve
        self.over = f'<g clip-path="url(#outside-vest)">{sleeve}{shade}</g>' + fore + shade2 + folds + cuff + hand

def chin_hand(x, y, ang):
    """A mitten hand resting on his chin, drawn over the head so the jaw doesn't hide it."""
    return (f'<g transform="translate({x} {y}) rotate({ang})"><path d="{MITTEN}" fill="{HIDE}" {SW}/>'
            f'<path d="M15 -3.6 H25 M15 3.6 H25" stroke="{LINE}" stroke-width="2" stroke-linecap="round" stroke-opacity=".7"/></g>')

def thumb(x, y, ang):
    """A thumb wrapping round the front edge of whatever the hand holds."""
    return (f'<g transform="translate({x} {y}) rotate({ang})"><rect x="-2" y="-4" width="15" height="8" rx="4" fill="{HIDE}" {SW}/>'
            f'<circle cx="11" cy="0" r="1.3" fill="{LINE}"/></g>')

def zzz(x, y, size):
    """A sleepy "z" drawn as a stroke, so it needs no font."""
    return f'<path d="M{x} {y} h{size} l-{size} {size*1.15:.1f} h{size}" fill="none" stroke="{GREEN}" stroke-opacity=".6" stroke-width="{size/5:.1f}" stroke-linecap="round" stroke-linejoin="round"/>'

def coin(x,y,r=22):
    s=r/26*0.34
    return (f'<circle cx="{x}" cy="{y}" r="{r}" fill="{GOLD}" stroke="{GOLD_D}" stroke-width="3.5"/>'
            f'<g transform="translate({x} {y}) scale({s:.3f}) translate(-45 -48.2)" fill="none" stroke="#8a6418" stroke-width="9" stroke-linecap="round">'
            f'<circle cx="45" cy="41" r="18"/><path d="M63 25 V55 C63 66.8 54.6 73.4 42.8 73.4 H31"/></g>')

def ledger(x,y,w=70,h=54,rot=0):
    """A ledger book: green cloth cover with gold corners and label, cream page edges showing at the bottom and right."""
    c=6
    return f'''<g transform="rotate({rot} {x+w/2} {y+h/2})">
  <path d="M{x+4} {y+h} h{w} v-{h-6} l5 4 v{h-2} h-{w} Z" fill="{CREAM}" {SW}/>
  <g stroke="{LINE}" stroke-width="1" stroke-opacity=".4"><path d="M{x+8} {y+h+2} h{w-2} M{x+w+5} {y+8} v{h-6}"/></g>
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="4" fill="{LEDGER}" {SW}/>
  <rect x="{x}" y="{y}" width="9" height="{h}" rx="3" fill="{LEDGER_SPINE}"/>
  <g fill="{GOLD}"><path d="M{x+w} {y} v{c+4} l-{c+4} -{c+4} Z"/><path d="M{x+w} {y+h} v-{c+4} l-{c+4} {c+4} Z"/></g>
  <rect x="{x+w/2-14}" y="{y+h/2-9}" width="32" height="18" rx="3" fill="{GOLD}" stroke="{GOLD_D}" stroke-width="1.5"/>
  <g transform="translate({x+w/2+2} {y+h/2}) scale(0.16) translate(-45 -48.2)" fill="none" stroke="#8a6418" stroke-width="10" stroke-linecap="round">
    <circle cx="45" cy="41" r="18"/><path d="M63 25 V55 C63 66.8 54.6 73.4 42.8 73.4 H31"/></g>
</g>'''

def invitation(x, y, w=100, h=72, rot=0):
    """An invitation card: cream with a gold inner line, carrying the logo (green square, cream g, gold eye) in the middle."""
    k = h*0.62/96
    return f'''<g transform="rotate({rot} {x+w/2} {y+h/2})">
  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="5" fill="#fffdf8" {SW}/>
  <rect x="{x+5}" y="{y+5}" width="{w-10}" height="{h-10}" rx="2.5" fill="none" stroke="{GOLD}" stroke-width="2"/>
  <g transform="translate({x+w/2} {y+h/2}) scale({k:.3f}) translate(-48 -48)"><rect width="96" height="96" rx="22" fill="{GREEN}"/>
    <g fill="none" stroke="{CREAM}" stroke-width="9" stroke-linecap="round"><circle cx="45" cy="41" r="18"/><path d="M63 25 V55 C63 66.8 54.6 73.4 42.8 73.4 H31"/></g>
    <ellipse cx="45" cy="41" rx="10" ry="6.5" fill="{GOLD}"/><ellipse cx="45" cy="41" rx="2" ry="6" fill="{GREEN}"/></g>
</g>'''

ANIM_CSS = """
.figure { transform-origin: 160px 366px; animation: breathe 4s ease-in-out infinite; }
@keyframes breathe { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(1.008, 1.016); } }
.nod { transform-box: fill-box; transform-origin: 35% 90%; animation: nod 4s ease-in-out infinite; }
@keyframes nod { 0%, 100% { transform: rotate(-2deg); } 50% { transform: rotate(2.5deg); } }
.z { opacity: 0; transform-box: fill-box; transform-origin: center; animation: float-z 3.2s ease-out infinite; }
.z2 { animation-delay: 1.6s; }
@keyframes float-z { 0% { opacity: 0; transform: translate(-6px, 14px) scale(.7); } 25% { opacity: 1; }
                     80% { opacity: .9; } 100% { opacity: 0; transform: translate(6px, -14px) scale(1.1); } }
.wave-arm { transform-origin: 200px 188px; animation: wave 2.4s ease-in-out infinite; }
@keyframes wave { 0%, 100% { transform: rotate(0deg); } 20% { transform: rotate(-7deg); } 40% { transform: rotate(3deg); }
                  60% { transform: rotate(-5deg); } 80% { transform: rotate(1deg); } }
.glint { opacity: 0; transform-origin: 266px 180px; animation: glint 2.4s ease-in-out infinite; }
@keyframes glint { 0%, 55%, 100% { opacity: 0; transform: scale(.6); } 70% { opacity: 1; transform: scale(1); } 85% { opacity: 0; transform: scale(1.15); } }
.blink .eyes { transform-box: fill-box; transform-origin: center; animation: blink 4.8s infinite; }
@keyframes blink { 0%, 90%, 100% { transform: scaleY(1); } 93% { transform: scaleY(.1); } 96% { transform: scaleY(1); } }
.read .pupil { animation: scan 3.2s ease-in-out infinite; }
@keyframes scan { 0%, 100% { transform: translate(-3px, 2px); } 40% { transform: translate(3px, 2px); } 48% { transform: translate(3px, 4px); }
                  56% { transform: translate(-3px, 4px); } 90% { transform: translate(-3px, 2px); } }
.puzzle-q { transform-box: fill-box; transform-origin: 50% 100%; animation: wonder 2.6s ease-in-out infinite; }
@keyframes wonder { 0%, 100% { transform: rotate(-8deg) translateY(0); } 50% { transform: rotate(8deg) translateY(-4px); } }
.tilt { transform-box: fill-box; transform-origin: 35% 90%; animation: tilt 3.4s ease-in-out infinite; }
@keyframes tilt { 0%, 100% { transform: rotate(-2deg); } 50% { transform: rotate(3deg); } }
.tilt.blink .eyes { animation: blink 4.8s infinite; }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; } .z { opacity: .7; } .glint { opacity: 0; } }
"""

def card(inner,label,bare=False):
    bg = '' if bare else '<rect width="300" height="400" rx="24" fill="#f6f1e2"/>'
    cap = '' if bare else f'<text x="150" y="392" text-anchor="middle" font-family="Inter, sans-serif" font-size="13" fill="#5b6b62">{label}</text>'
    vb = '0 0 300 380' if bare else '0 0 300 400'
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}">
<defs>{ARGYLE}
<linearGradient id="turn" x1="96" x2="212" y1="0" y2="0" gradientUnits="userSpaceOnUse">
  <stop offset="0" stop-color="#1f3a1d" stop-opacity=".26"/><stop offset=".42" stop-color="#1f3a1d" stop-opacity="0"/>
  <stop offset=".78" stop-color="#fff8e6" stop-opacity=".10"/><stop offset="1" stop-color="#1f3a1d" stop-opacity=".10"/></linearGradient>
<clipPath id="in-sweater"><path d="{SWEATER} Z"/></clipPath>
<clipPath id="outside-vest"><path clip-rule="evenodd" d="M0 0 H300 V400 H0 Z M128 165 C116 165 104 170 101 181 C93 200 97 222 99 240 C101 249 96 257 97 266 C102 280 120 286 152 286 C184 286 202 280 207 266 C208 257 203 249 205 240 C207 222 213 200 205 181 C200 170 190 165 178 165 Z"/></clipPath></defs>
{bg}
<ellipse cx="160" cy="366" rx="104" ry="9" fill="{GREEN}" fill-opacity=".12"/>
<g class="figure">{inner}</g>
<style>{ANIM_CSS}</style>
{cap}
</svg>'''

def pose(arms, prop, front="", head_svg=None, over_head=""):
    """Arms marked behind go under the prop (their thumbs come round its front); the rest go over it."""
    back = "".join(a.over for a in arms if a.behind)
    fore = "".join(a.over for a in arms if not a.behind)
    return body("".join(a.under for a in arms)) + back + prop + fore + front + (head_svg or head()) + over_head

def wave_pose():
    """Ledger tucked under one arm, holding the coin up; the coin arm waves from the shoulder."""
    far = arm((106,186),(86,224),(106,258),10, far=True)
    near = arm((200,188),(232,210),(246,202),-55)
    glint = (f'<g class="glint" stroke="#f3d27a" stroke-width="3" stroke-linecap="round">'
             f'<path d="M290 160 l7 -7"/><path d="M294 176 l9 -1"/><path d="M280 152 l1 -9"/></g>')
    return (body(far.under + near.under) + f'<g class="wave-arm">{near.over}{coin(266,180,20)}{thumb(252,192,-62)}{glint}</g>'
            + ledger(88,230,62,50,-12) + far.over + f'<g class="blink">{head()}</g>')

poses = {
 # holding the ledger up to read it: fingers behind, thumbs round the front, book tilted
 "books": (pose([arm((106,186),(88,228),(118,276),-8, far=True, behind=True), arm((200,186),(228,226),(214,252),185, behind=True)],
                ledger(116,214,80,62,-8), thumb(124,272,-30) + thumb(205,246,192), f'<g class="blink read">{head()}</g>'), "keeping the books"),
 # ledger tucked under one arm, holding the coin up to show you
 "wave":  (wave_pose(), "hi! (with the coin)"),
 # holding an invitation out in both hands: fingers behind, thumbs round the front
 "invite": (pose([arm((106,186),(84,226),(106,262),-8, far=True, behind=True), arm((200,186),(228,224),(208,250),185, behind=True)],
                invitation(104,206,106,76,-4), thumb(108,256,-14) + thumb(208,246,184), f'<g class="blink">{head()}</g>'), "you're invited"),
 "puzzled": (pose([arm((106,186),(86,224),(106,258),10, far=True), arm((200,188),(232,212),(206,178),-100)],
                ledger(88,230,62,50,-12),
                f'<g class="puzzle-q"><path d="M236 42 C236 26 262 24 263 40 C264 52 250 54 250 66" fill="none" stroke="{GREEN}" stroke-width="7" stroke-linecap="round"/>'
                f'<circle cx="250" cy="80" r="4.5" fill="{GREEN}"/></g>',
                f'<g transform="rotate(-7 150 160)"><g class="tilt blink">{head(look=(2, -4))}</g></g>',
                chin_hand(203, 182, -95)), "hmm, something went wrong"),
 "doze":  (pose([arm((106,188),(92,234),(124,266),-14, far=True), arm((200,188),(216,236),(188,262),196)],
                ledger(112,250,80,50,7),
                f'<g class="z z1">{zzz(238,44,11)}</g><g class="z z2">{zzz(256,26,8)}</g>',
                f'<g transform="rotate(9 150 160)"><g class="nod">{head(closed=True)}</g></g>'), "nothing to review"),
}
APP_LABELS = {"invite": "Glen the gator holding out a gmoney invitation", "doze": "Glen the gator dozing over his ledger", "wave": "Glen the gator holding up a gold coin",
              "books": "Glen the gator reading his ledger",
              "puzzled": "Glen the gator looking puzzled"}
APP_DIR = os.path.join(os.path.dirname(__file__), "..", "..", "apps", "web", "public")
if sys.argv[1:] == ["--app"]:
    # transparent, uncaptioned poses used by the web app
    for name, file in (("doze", "glen-doze.svg"), ("invite", "glen-invite.svg"), ("wave", "glen-wave.svg"), ("books", "glen-books.svg"), ("puzzled", "glen-puzzled.svg")):
        p, l = poses[name]
        svg = card(p, l, bare=True).replace('<svg xmlns="http://www.w3.org/2000/svg"', f'<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="{APP_LABELS[name]}"', 1)
        open(os.path.join(APP_DIR, file), "w").write(svg)
    sys.exit(0)
for name in sys.argv[1:] or poses:
    p,l = poses[name]; open(os.path.join(OUT_DIR, f"{name}.svg"),"w").write(card(p,l))
