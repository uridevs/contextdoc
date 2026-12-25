#!/usr/bin/env bash
# The milestone 1 demo, run by CI after the build on every system and Node version:
# init, capability add, three claims, links to the code and a test, check, render and lint, in a new git repository.
# Usage: bash scripts/demo.sh <folder that does not exist yet>
set -euo pipefail

repository="$(cd "$(dirname "$0")/.." && pwd)"
ctxdoc="$repository/packages/cli/dist/bin.js"
demo="$1"

mkdir "$demo"
cd "$demo"
git init --quiet
mkdir src
cp "$repository/fixtures/sample-app/src/pricing.ts" src/pricing.ts
mkdir test
cp "$repository/fixtures/sample-app/test/pricing.test.ts" test/pricing.test.ts
git -c user.name=Demo -c user.email=demo@example.com commit --quiet --allow-empty -m "Start the demo"
export CONTEXTDOC_ACTOR_NAME="Demo Author"
export CONTEXTDOC_ACTOR_EMAIL="demo@example.com"

node "$ctxdoc" init
node "$ctxdoc" capability add order-pricing --title "Order price" \
  --summary "How the price of a book order is computed." --path src/pricing.ts
added="$(node "$ctxdoc" claim add order-pricing --kind rule --audience both \
  --text "Five or more copies of the same title get 10% off that title." --source ticket:SHOP-12)"
echo "$added"
[[ "$added" =~ clm-[0-9a-z]{8} ]]
node "$ctxdoc" link "${BASH_REMATCH[0]}" src/pricing.ts#priceOrder src/pricing.ts#BULK_QUANTITY \
  --test "asserts-real:test/pricing.test.ts#takes 10 % off from five copies of the same title"
added="$(node "$ctxdoc" claim add order-pricing --kind rule --audience both \
  --text "The tax is applied after the discount." --source ticket:SHOP-13)"
echo "$added"
[[ "$added" =~ clm-[0-9a-z]{8} ]]
node "$ctxdoc" link "${BASH_REMATCH[0]}" src/pricing.ts#priceOrder --signature
node "$ctxdoc" link "${BASH_REMATCH[0]}" src/pricing.ts
node "$ctxdoc" check
node "$ctxdoc" claim add order-pricing --kind rule --audience both \
  --text "Amounts are rounded to the cent, half up." --source ticket:SHOP-14
node "$ctxdoc" render
node "$ctxdoc" lint
node "$ctxdoc" show order-pricing
node "$ctxdoc" show --file src/pricing.ts
