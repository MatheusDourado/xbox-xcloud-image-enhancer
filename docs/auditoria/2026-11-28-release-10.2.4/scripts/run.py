"""Runs the audit bench (bench.html) in Chromium with the real GPU and writes JSON results.

Usage (from the repo root):
  uv run -p 3.12 --no-project --with playwright==1.60.0 python docs/auditoria/2026-11-28-release-10.2.4/scripts/run.py \
    <bundle-url> <cases.json> [out.json]
bundle-url: /output/restoration.bundle.js (this tree's build) or /before/restoration.bundle.js, served from
BEFORE_DIR/output (a build of another commit, e.g. `git archive v10.2.4 | tar -x -C DIR` then tools/build.py there).
BENCH_CLIP: output/videos/<clip>.mp4 (default reference; tagged709 = the same clip with BT.709 VUI tags, see the report).
Raw results go to output/eval/ (ignored); the report keeps the numbers.
"""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[4]
BEFORE = os.environ.get('BEFORE_DIR')


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        """Serves /before/* from BEFORE_DIR/output (the tag build), the rest from the repo root."""
        if BEFORE and path.startswith('/before/'):
            return str(Path(BEFORE) / 'output' / path[len('/before/'):].split('?')[0])
        return super().translate_path(path)

    def log_message(self, format, *args):
        """Silences the request log."""


def main():
    """Loads the bench once per bundle and runs each case in order."""
    bundle, cases_file = sys.argv[1], sys.argv[2]
    cases = json.loads(Path(cases_file).read_text())
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Handler, directory=str(ROOT)))
    Thread(target=server.serve_forever, daemon=True).start()
    out = {'bundle': bundle, 'runs': []}
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--enable-gpu', '--enable-unsafe-webgpu', '--autoplay-policy=no-user-gesture-required',
                                          '--ignore-gpu-blocklist'])
        page = browser.new_page(viewport={'width': 1280, 'height': 800})
        page.on('console', lambda m: print('console:', m.text, file=sys.stderr) if m.type in ('error', 'warning') else None)
        page.goto(f'http://127.0.0.1:{server.server_port}/{Path(__file__).resolve().parent.relative_to(ROOT)}/bench.html?bundle={bundle}&clip={os.environ.get("BENCH_CLIP", "reference")}')
        page.wait_for_function('() => !!window.B')
        out['env'] = page.evaluate('B.ready()')
        for case in cases:
            row = page.evaluate('cfg => cfg.kind === "sharpness" ? B.sharpness(cfg) : B.session(cfg)', case)
            if row.get('kind') == 'sharpness':
                print(json.dumps(row), file=sys.stderr)
                out['runs'].append(row)
                continue
            print(json.dumps({k: row.get(k) for k in ('renderer', 'path', 'fluid', 'stress', 'limit', 'fps', 'refused', 'busySkipped',
                                                      'videoSkipped', 'interval', 'latency', 'maxInFlight', 'gpu')}), file=sys.stderr)
            out['runs'].append(row)
        browser.close()
    server.shutdown()
    text = json.dumps(out, indent=1)
    if len(sys.argv) > 3:
        Path(sys.argv[3]).write_text(text)
    print(text if len(sys.argv) <= 3 else f'wrote {sys.argv[3]}')


if __name__ == '__main__':
    main()
