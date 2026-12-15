#!/usr/bin/env bash
# Fetches the two things the build bundles but git doesn't store:
#  1) payload/       = the latest published Marco (from the same updates/marco.json feed Marco's own updater uses)
#  2) vendor/python/ = the official Windows embeddable Python (fallback if the PC has no Python)
set -euo pipefail
cd "$(dirname "$0")/.."
FEED="https://mmrivera21.github.io/bk-110139f5670e30/updates/marco.json"
PYVER="3.12.8"
python3 - "$FEED" <<'PY'
import hashlib, json, sys, urllib.request, zipfile, io, shutil
m = json.loads(urllib.request.urlopen(sys.argv[1], timeout=30).read().decode("utf-8-sig"))
b = None
for u in m["zip_urls"]:
    try:
        d = urllib.request.urlopen(u, timeout=60).read()
        if len(d) == int(m["size"]) and hashlib.sha256(d).hexdigest() == m["sha256"].lower():
            b = d
            break
    except Exception as e:
        print("skip", u, e)
if b is None:
    sys.exit("could not download a verified Marco zip")
shutil.rmtree("payload", ignore_errors=True)
zipfile.ZipFile(io.BytesIO(b)).extractall("payload")
print("payload = Marco", m["version"])
PY
if [ ! -f vendor/python/python.exe ]; then
  mkdir -p vendor/python
  curl -fsSL -o vendor/py.zip "https://www.python.org/ftp/python/$PYVER/python-$PYVER-embed-amd64.zip"
  (cd vendor/python && unzip -oq ../py.zip)
  rm -f vendor/python/python3*._pth   # no ._pth: normal sys.path, so "python run.py" and "-m marco_engine.updater" import from the Marco folder
fi
echo "ready"
