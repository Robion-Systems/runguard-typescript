#!/usr/bin/env node
// Fails CI when src/capture.ts's SDK_VERSION constant drifts from package.json.
// SDK_VERSION is emitted in the sdk_version auto-metadata field; a stale
// constant would silently lie about which SDK customers are running.
const fs = require('node:fs');
const path = require('node:path');

const pkg = require(path.join(__dirname, '..', 'package.json'));
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'capture.ts'), 'utf8');
const expected = `SDK_VERSION = '${pkg.version}'`;

if (!src.includes(expected)) {
  console.error(
    `SDK_VERSION mismatch: package.json is ${pkg.version} but src/capture.ts does not contain \`${expected}\`. ` +
      'Update SDK_VERSION in src/capture.ts to match the package version.',
  );
  process.exit(1);
}
