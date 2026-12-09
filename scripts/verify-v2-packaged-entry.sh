#!/usr/bin/env bash
# Exercise the runtime in the actual release ZIP. No checkout application
# modules, provider credentials or live stores are used by the fixture.
set -euo pipefail
archive="${1:?expected the built FC ZIP}"
source_root="${2:?expected the selected application checkout}"
test_file=test/v2/invited-task-context.test.mjs
fixture=test/v2/fixtures/agent-context-derivation.mjs
package_root=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/fc-entry-XXXXXX")
trap 'rm -rf "$package_root"' EXIT
unzip -q "$archive" -d "$package_root"
chmod 0755 "$package_root/runtime/node"
(
  cd "$package_root"
  test "$(./runtime/node -p 'process.platform + "/" + process.arch')" = "linux/x64"
  ./runtime/node -e 'import("node:sqlite").then(() => console.log("Packaged SQLite runtime ready"))'
  ./runtime/node --input-type=module - "$source_root" <<'JS'
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
const packaged = 'web-dist/assets';
const built = join(process.argv[2], 'web-dist/assets');
const sidecars = directory => existsSync(directory) ? readdirSync(directory).filter(name => name.endsWith('.br')).sort() : [];
const actual = sidecars(packaged), expected = sidecars(built);
if (existsSync(built) && JSON.stringify(actual) !== JSON.stringify(expected)) throw Error('PACKAGED_BROTLI_ASSETS_MISMATCH');
for (const name of actual) {
  const original = join(packaged, name.slice(0, -3));
  const source = readFileSync(original), encoded = readFileSync(join(packaged, name));
  if (encoded.length >= readFileSync(original + '.gz').length ||
      !brotliDecompressSync(encoded, { maxOutputLength: source.length }).equals(source))
    throw Error('PACKAGED_BROTLI_CONTENT_MISMATCH');
}
console.log(`Packaged Brotli representations verified: ${actual.length}`);
JS
)

if [[ -f "$source_root/$test_file" || -f "$source_root/src/v2/invited-task-context.mjs" ]]; then
  mkdir -p "$package_root/test/v2/fixtures"
  cp "$source_root/$test_file" "$package_root/$test_file"
  cp "$source_root/$fixture" "$package_root/$fixture"
  clarification_fixture=test/v2/fixtures/sql-requirement.mjs
  if [[ -f "$source_root/$clarification_fixture" ]]; then
    cp "$source_root/$clarification_fixture" "$package_root/$clarification_fixture"
  fi
  (cd "$package_root" && ./runtime/node --test "$test_file")
else
  echo "Selected historical source predates the invited task HTTP test"
fi
