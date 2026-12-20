# 预渲染参考字形 -> 向量，供 match-fast.py 秒级匹配
import os, sys, json
sys.stdout.reconfigure(encoding='utf-8')
from PIL import Image, ImageDraw, ImageFont
import numpy as np
SIZE = 64
FONTS = [
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/msyhbd.ttc',
    'C:/Windows/Fonts/simhei.ttf',
    'C:/Windows/Fonts/simsun.ttc',
    'C:/Windows/Fonts/Deng.ttf',
    'C:/Windows/Fonts/NotoSansSC-VF.ttf',
]
pool = []
for hi in range(0xB0, 0xF8):
    for lo in range(0xA1, 0xFF):
        try: pool.append(bytes([hi, lo]).decode('gb2312'))
        except: pass
print('chars', len(pool), flush=True)

def render_with(font, ch):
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
    n = np.linalg.norm(v) + 1e-6
    return v / n

os.makedirs('fast-ref', exist_ok=True)
json.dump(pool, open('fast-ref/chars.json', 'w', encoding='utf-8'), ensure_ascii=False)
for fi, fp in enumerate(FONTS):
    if not os.path.exists(fp):
        print('missing', fp); continue
    out_path = f'fast-ref/f{fi}.npy'
    if os.path.exists(out_path):
        print('skip', out_path, flush=True); continue
    try:
        font = ImageFont.truetype(fp, SIZE)
    except Exception as e:
        print('font fail', fp, e); continue
    vecs = []
    for idx, ch in enumerate(pool):
        v = render_with(font, ch)
        vecs.append(v if v is not None else np.zeros(SIZE*SIZE, dtype=np.float32))
        if idx % 1000 == 0: print('font', fi, 'progress', idx, flush=True)
    arr = np.stack(vecs).astype(np.float32)
    np.save(out_path, arr)
    print('saved', out_path, arr.shape, flush=True)
print('DONE')
