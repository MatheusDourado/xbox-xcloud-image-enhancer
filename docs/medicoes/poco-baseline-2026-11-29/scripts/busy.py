"""GPU busy % of the app per time bin from a Perfetto trace (gpu_work_period), to split ABAB windows.

Usage: python3 busy.py <pftrace.py> <trace> [bin_s]
"""
import sys, importlib.util
spec = importlib.util.spec_from_file_location('pf', sys.argv[1]); pf = importlib.util.module_from_spec(spec); spec.loader.exec_module(pf)
W = pf.gpu_work(sys.argv[2]); b = float(sys.argv[3]) if len(sys.argv) > 3 else 10
t0 = W[0]['startMs']; bins = {}
for p in W:
    k = int((p['startMs'] - t0) / 1000 // b); a, n = bins.get(k, (0, 0)); bins[k] = (a + max(p['uids'].values()), n + p['lengthMs'])
for k in sorted(bins):
    a, n = bins[k]; print(f'{k*b:6.0f}s {100*a/n:5.1f}%')
