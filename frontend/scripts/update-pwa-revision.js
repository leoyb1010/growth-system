const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const inputs = [
  'public/manifest.webmanifest',
  'public/favicon.ico',
  'public/icons/apple-touch-icon.png',
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/icon-maskable-192.png',
  'public/icons/icon-maskable-512.png',
];
function computeRevision(extra = '') {
  const hash = crypto.createHash('sha256');
  for (const file of inputs) hash.update(fs.readFileSync(path.join(ROOT, file)));
  hash.update(extra);
  return hash.digest('hex').slice(0, 16);
}

if (require.main === module) {
  const revision = computeRevision();
  const output = `self.__PWA_REVISION__ = '${revision}';\n`;
  fs.writeFileSync(path.join(ROOT, 'public/pwa-revision.js'), output);
  console.log(`PWA revision ${revision}`);
}

module.exports = { computeRevision, inputs };
