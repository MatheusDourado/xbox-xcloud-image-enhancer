"""Blocking-grid check (field-research H1): mean luma step across each column/row boundary, grouped by position mod 4/8/16.

A step that peaks at boundaries 3|4, 7|8, 15|16 is residual codec blocking on that grid; a flat profile means none.
Usage: python3 grid.py frame.png [...]
"""
import sys
import numpy as np
from PIL import Image

def profile(y, axis, mod):
    d = np.abs(np.diff(y, axis=axis)).mean(axis=1 - axis)  # boundary k sits between pixel k and k+1
    k = np.arange(d.size) % mod
    p = np.array([d[k == i].mean() for i in range(mod)])
    return p / p.mean()

for f in sys.argv[1:]:
    rgb = np.asarray(Image.open(f).convert('RGB'), dtype=np.float64)
    y = rgb @ [0.2126, 0.7152, 0.0722]
    for axis, name in ((1, 'x'), (0, 'y')):
        p = profile(y, axis, 16)
        print(f'{f} {name} mod16', ' '.join(f'{v:.2f}' for v in p), '| edge 15|16 / median', round(p[15] / np.median(p), 3), 'edge 3|4', round(p[3] / np.median(p), 3))

# Flat-area version: steps across a boundary where both sides are smooth (where blocking shows), mod 4 and mod 16.
def flat_ratio(y, axis, mod):
    yy = y if axis == 1 else y.T
    d = np.abs(np.diff(yy, axis=1))          # d[:,k] = step between k and k+1
    left, mid, right = d[:, :-2], d[:, 1:-1], d[:, 2:]
    flat = (left < 1.0) & (right < 1.0)       # smooth on both sides (code values)
    k = (np.arange(mid.shape[1]) + 1) % mod
    s = np.array([mid[:, k == i][flat[:, k == i]].mean() for i in range(mod)])
    return s / np.median(s)

print('flat-area step / median, by boundary k|k+1 (mod 4 and mod 16):')
for f in sys.argv[1:]:
    y = np.asarray(Image.open(f).convert('RGB'), dtype=np.float32).dot(np.float32([0.2126, 0.7152, 0.0722]))
    for axis, name in ((1, 'x'), (0, 'y')):
        print(f, name, 'mod4', ' '.join(f'{v:.2f}' for v in flat_ratio(y, axis, 4)), '| mod16', ' '.join(f'{v:.2f}' for v in flat_ratio(y, axis, 16)))
