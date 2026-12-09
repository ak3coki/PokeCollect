#!/usr/bin/env bash
# Data updated often (TCGplayer prices, price history, eBay listings) lives on the "data" branch, rewritten at
# each update as one commit with no history (force-push), so the repository does not grow. GitHub Pages is built
# from main + that branch (.github/workflows/pages.yml).
#   tools/data-branch.sh pull   copy the branch's files into data/
#   tools/data-branch.sh push   publish data/tcgcsv, data/history, data/listings.bin, data/alert-cards.json, data/market* as the new branch
set -euo pipefail
FILES="data/tcgcsv data/history data/listings.bin data/alert-cards.json data/market data/market-movers.json data/ref-stats.json data/sales.bin data/shops.bin data/shops-hist.bin data/sellers.bin"
REPO="https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
case "$1" in
  pull)
    rm -rf _data
    git clone -q --depth 1 --branch data "$REPO" _data
    cp -r _data/data/. data/
    rm -rf _data ;;
  push)
    rm -rf _pub && mkdir -p _pub/data
    for f in $FILES; do [ -e "$f" ] && cp -r "$f" _pub/data/; done
    cd _pub
    git init -q -b data
    git add -A
    git -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
      commit -qm "Data (rewritten at each update, no history)"
    git push -q -f "$REPO" data
    cd .. && rm -rf _pub ;;
esac
