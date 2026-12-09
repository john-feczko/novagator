#!/usr/bin/env python3
"""Make the "Start walkthrough" page for a Novagator draft.

    python3 make_walkthrough_page.py <building folder> [out.html]

Reads building.json and each floor<F>.graph.json in the folder and writes one
self-contained HTML page (default: walkthrough.html next to the folder) that
shows each floor's draft map and a button that opens the Novagator capture app
with that floor already loaded. The draft travels inside the link, so nothing
has to be uploaded anywhere. Standard library only.
"""
import base64, html, json, os, sys, zlib

CAPTURE = 'https://novagator.vercel.app/capture.html'


def link(manifest, file, graph):
    payload = {'v': 1, 'manifest': manifest, 'file': file, 'graph': graph}
    raw = json.dumps(payload, separators=(',', ':')).encode()
    b64 = base64.urlsafe_b64encode(zlib.compress(raw, 9)).decode().rstrip('=')
    return f'{CAPTURE}#draft={b64}'


def svg(graph):
    N = {n['id']: n for n in graph['nodes']}
    if not N:
        return ''
    xs = [n['x'] for n in N.values()]; ys = [n['y'] for n in N.values()]
    pad = 3
    x0, x1, y0, y1 = min(xs) - pad, max(xs) + pad, min(ys) - pad, max(ys) + pad
    w, h = x1 - x0, y1 - y0
    out = [f'<svg viewBox="{x0:.2f} {-y1:.2f} {w:.2f} {h:.2f}" xmlns="http://www.w3.org/2000/svg">']
    for e in graph['edges']:
        a, b = N.get(e['a']), N.get(e['b'])
        if not a or not b:
            continue
        guess = e.get('inferred') or a.get('inferred') or b.get('inferred')
        cls = 'hall' if e['kind'] == 'corridor' else 'link'
        out.append(f'<line class="{cls}{" guess" if guess else ""}" x1="{a["x"]}" y1="{-a["y"]}" x2="{b["x"]}" y2="{-b["y"]}"/>')
    fs = max(0.9, min(w, h) / 45)
    for n in N.values():
        t = n['type']
        if t in ('room', 'restroom', 'stairs', 'elevator'):
            cls = {'room': 'room', 'restroom': 'wc', 'stairs': 'st', 'elevator': 'el'}[t]
            out.append(f'<circle class="{cls}{" guess" if n.get("inferred") else ""}" cx="{n["x"]}" cy="{-n["y"]}" r="{fs*0.45:.2f}"/>')
            lab = n.get('room') if t == 'room' else (n.get('name') or n.get('room') or t)
            if lab:
                out.append(f'<text x="{n["x"]}" y="{-n["y"] - fs*0.7:.2f}" font-size="{fs:.2f}">{html.escape(str(lab))}</text>')
        elif t == 'door':
            out.append(f'<circle class="door" cx="{n["x"]}" cy="{-n["y"]}" r="{fs*0.18:.2f}"/>')
    out.append('</svg>')
    return ''.join(out)


def main():
    folder = sys.argv[1]
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(folder)), 'walkthrough.html')
    m = json.load(open(os.path.join(folder, 'building.json')))
    cards = []
    for f in m['floors']:
        g = json.load(open(os.path.join(folder, f['graph'])))
        url = link(m, f['graph'], g)
        rooms = sum(1 for n in g['nodes'] if n['type'] in ('room', 'restroom'))
        guesses = sum(1 for n in g['nodes'] if n.get('inferred'))
        label = html.escape(f.get('label') or f'Floor {f["id"]}')
        print(f'{label}: link is {len(url):,} characters', file=sys.stderr)
        cards.append(f'''
<section class="card">
  <h2>{label}</h2>
  <p class="meta">{rooms} rooms · {len(g["nodes"])} map points · {guesses} guesses to check on site</p>
  <div class="map">{svg(g)}</div>
  <a class="go" href="{html.escape(url)}" target="_blank" rel="noopener">Start walkthrough · {label}</a>
  <button class="copy" data-url="{html.escape(url)}">Copy link (to open on your phone)</button>
</section>''')
    name = html.escape(m['name'])
    page = f'''<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{name} · Novagator walkthrough</title>
<style>
:root {{ --navy:#0f1b2d; --blue:#2563eb; --line:#e5e7eb; --muted:#6b7280; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; background:#f6f7f9; color:#111827; }}
header {{ background:var(--navy); color:#fff; padding:20px; }}
header small {{ color:#93b4ff; letter-spacing:.04em; font-weight:600; }}
header h1 {{ margin:4px 0 0; font-size:24px; }}
main {{ max-width:640px; margin:0 auto; padding:14px; display:grid; gap:14px; }}
.card {{ background:#fff; border:1px solid var(--line); border-radius:16px; padding:16px; }}
.card h2 {{ margin:0; font-size:19px; }}
.meta {{ margin:2px 0 10px; color:var(--muted); font-size:13px; }}
.map {{ border:1px solid var(--line); border-radius:12px; background:#fbfcfd; padding:6px; }}
.map svg {{ width:100%; height:auto; max-height:56vh; display:block; }}
.hall {{ stroke:#9aa5b5; stroke-width:.9; stroke-linecap:round; }}
.link {{ stroke:#cbd5e1; stroke-width:.2; }}
.guess {{ stroke:#f59e0b; }}
circle.room {{ fill:#2563eb; }} circle.wc {{ fill:#0891b2; }} circle.st {{ fill:#7c3aed; }} circle.el {{ fill:#db2777; }} circle.door {{ fill:#16a34a; }}
circle.guess {{ fill:#f59e0b; }}
text {{ fill:#374151; text-anchor:middle; font-family:system-ui,sans-serif; }}
.go {{ display:block; text-align:center; margin-top:12px; background:var(--blue); color:#fff; text-decoration:none; font-weight:650; font-size:17px; padding:14px; border-radius:12px; }}
.copy {{ width:100%; margin-top:8px; font:inherit; padding:10px; border-radius:10px; border:1px solid var(--line); background:#fff; }}
.how ol {{ margin:6px 0 0; padding-left:20px; color:#374151; display:grid; gap:6px; }}
.legend {{ font-size:12px; color:var(--muted); margin-top:6px; }}
</style></head><body>
<header><small>NOVAGATOR · DRAFT MAP</small><h1>{name}</h1></header>
<main>
{"".join(cards)}
<section class="card how"><h2>How to finish it</h2><ol>
<li>Open this page on your iPhone (or copy the link and send it to yourself) and tap <b>Start walkthrough</b>.</li>
<li>Tap <b>Start walking</b> and walk the halls with the camera pointed at the room-number plaques. Each plaque you pass logs itself and shows where you are; the map fills in green as you go.</li>
<li>Tap the map for anything a camera can't see: locked doors, landmarks, things the map is missing. Orange = a guess to check.</li>
<li>Menu → <b>Finish &amp; publish to Novagator</b>. The floor appears on novagator.vercel.app.</li>
</ol><p class="legend">Map: grey = hallways, blue = rooms, teal = restrooms, purple = stairs, green dots = doors, orange = guesses.</p></section>
</main>
<script>
document.querySelectorAll('.copy').forEach(b => b.addEventListener('click', async () => {{
  try {{ await navigator.clipboard.writeText(b.dataset.url); b.textContent = 'Copied. Paste it into a message to yourself.' }}
  catch {{ prompt('Copy this link:', b.dataset.url) }}
}}))
</script>
</body></html>'''
    open(out, 'w').write(page)
    print(f'Wrote {out} ({len(page):,} bytes)', file=sys.stderr)


if __name__ == '__main__':
    main()
