"""Builds the extension package:  python build.py

dist/extension/   load this folder in chrome://extensions ("Load unpacked") to test
dist/*.zip        upload this file to the Chrome Web Store

Both hold exactly the same files, so what you test is what the store gets.
"""
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / 'dist'
FILES = [
    'manifest.json', 'background.js', 'sanitize.js', 'db.js', 'csv.js',
    'popup.html', 'popup.css', 'popup.js', 'look.js', 'reader.js',
    'results.html', 'results.css', 'results.js',
    'history.html', 'history.css', 'history.js',
    'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
]


def referenced_files():
    """Every local file named by the manifest, a page, a stylesheet or importScripts."""
    manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))
    yield manifest['background']['service_worker']
    yield manifest['action']['default_popup']
    yield from manifest['icons'].values()
    imports = re.search(r'importScripts\((.*?)\)', (ROOT / 'background.js').read_text(encoding='utf-8'))
    yield from re.findall(r"'([^']+)'", imports.group(1))
    for page in ROOT.glob('*.html'):
        html = page.read_text(encoding='utf-8')
        yield from re.findall(r'<(?:script|link|img)[^>]+(?:src|href)="([^"]+)"', html)
    for css in list(ROOT.glob('*.css')) + list(ROOT.glob('vendor/**/*.css')):
        for url in re.findall(r'url\(["\']?([^)"\']+)', css.read_text(encoding='utf-8')):
            if not url.startswith(('data:', '#', '%23')):
                yield (css.parent / url).resolve().relative_to(ROOT).as_posix()


def main():
    files = FILES + [p.relative_to(ROOT).as_posix() for p in sorted((ROOT / 'vendor').rglob('*')) if p.is_file()]
    problems = [f'missing file: {f}' for f in files if not (ROOT / f).is_file()]
    problems += [f'used but not packaged: {f}' for f in sorted(set(referenced_files()) - set(files))]
    for size in (16, 32, 48, 128):
        data = (ROOT / f'icons/icon{size}.png').read_bytes()
        if (int.from_bytes(data[16:20], 'big'), int.from_bytes(data[20:24], 'big')) != (size, size):
            problems.append(f'icons/icon{size}.png is not {size}x{size}')
    if problems:
        sys.exit('Not built:\n  ' + '\n  '.join(problems))

    version = json.loads((ROOT / 'manifest.json').read_text(encoding='utf-8'))['version']
    unpacked = DIST / 'extension'
    package = DIST / f'shopify-data-extractor-{version}.zip'
    if unpacked.exists():
        shutil.rmtree(unpacked)
    for f in files:
        target = unpacked / f
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / f, target)
    with zipfile.ZipFile(package, 'w', zipfile.ZIP_DEFLATED) as z:
        for f in files:
            z.write(unpacked / f, f)
    print(f'{len(files)} files, version {version}\n  test:   {unpacked}\n  upload: {package} ({package.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
