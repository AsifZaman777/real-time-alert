#!/bin/sh
# Rebuild everything from the raw files. Add --from-private to redo the de-identification first.
set -e
cd "$(dirname "$0")"
[ "$1" = "--from-private" ] && python3 src/deidentify.py
python3 src/clean.py
# These three only read the processed files, so they can run together.
python3 src/make_dictionary.py & dict=$!
python3 src/baselines.py & base=$!
(cd src && python3 -c "import nbformat; from nbclient import NotebookClient; n = nbformat.read('eda.ipynb', 4); NotebookClient(n, timeout=300).execute(); nbformat.write(n, 'eda.ipynb')") & eda=$!
wait $dict; wait $base; wait $eda
find README.md LICENSE datasheet.md docs ethics src results data/raw data/processed -type f ! -path '*/__pycache__/*' ! -path '*/.ipynb_checkpoints/*' ! -name .DS_Store | LC_ALL=C sort | xargs shasum -a 256 > CHECKSUMS.sha256
echo "done: $(wc -l < CHECKSUMS.sha256) files checksummed"
