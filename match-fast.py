import json, sys, base64, os
sys.stdout.reconfigure(encoding='utf-8')
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont
import numpy as np
SIZE = 64
b64 = open('font-new.b64', encoding='utf-8').read().strip()
open('font-new.ttf', 'wb').write(base64.b64decode(b64))
f = TTFont('font-new.ttf')
cmap = f.getBestCmap()
targets = sorted(cmap.keys())
pool = json.load(open('fast-ref/chars.json', encoding='utf-8'))
print('字体字符数:', len(cmap), '候选字:', len(pool), flush=True)

font = ImageFont.truetype('font-new.ttf', SIZE)
def render_target(ch):
    img = Image.new('L', (SIZE*2, SIZE*2), 0)
    d = ImageDraw.Draw(img)
    try: d.text((SIZE//2, SIZE//3), ch, fill=255, font=font)
    except: return None
    a = np.array(img)
    rows = np.any(a > 30, axis=1); cols = np.any(a > 30, axis=0)
    if not rows.any() or not cols.any(): return None
    r0, r1 = np.where(rows)[0][[0, -1]]; c0, c1 = np.where(cols)[0][[0, -1]]
    crop = a[r0:r1+1, c0:c1+1]
    im = Image.fromarray(crop).resize((SIZE, SIZE), Image.LANCZOS)
    arr = np.array(im, dtype=np.float32) / 255.0
    v = arr.ravel()
    return v / (np.linalg.norm(v) + 1e-6)

valid = []
T = []
for cp in targets:
    v = render_target(chr(cp))
    if v is not None:
        valid.append(cp); T.append(v)
T = np.stack(T).astype(np.float32) if T else np.zeros((0, SIZE*SIZE), dtype=np.float32)
best = np.full((len(valid), len(pool)), -1.0, dtype=np.float32)
for fi in range(6):
    p = f'fast-ref/f{fi}.npy'
    if not os.path.exists(p): continue
    ref = np.load(p)  # C x 4096
    sim = T @ ref.T   # T x C
    np.maximum(best, sim, out=best)
    print('font', fi, 'done', flush=True)
out = {}
# for each target get top3
for ti, cp in enumerate(valid):
    row = best[ti]
    idxs = np.argpartition(-row, 3)[:3]
    idxs = idxs[np.argsort(-row[idxs])]
    tops = [(pool[i], float(row[i])) for i in idxs if row[i] > -0.5]
    bestc = tops[0] if tops else ('', 0)
    out[str(cp)] = {'char': bestc[0], 'score': round(bestc[1], 3), 'alts': [(c, round(s, 3)) for c, s in tops[1:]]}
for cp in targets:
    if str(cp) in out: continue
    out[str(cp)] = {'char': '', 'score': 0, 'alts': []}
json.dump(out, open('font-map-v3.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
for k in list(out)[:3]:
    print(k, out[k]['char'], out[k]['score'])
print('已存 font-map-v3.json')
