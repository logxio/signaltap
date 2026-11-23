import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';

const manifestPath = 'app/app.json';
const output = 'artifacts/signaltap-0.1.0.ehpk';
const manifestBytes = readFileSync(manifestPath);
const manifest = JSON.parse(manifestBytes.toString());
assert.equal(manifest.package_id, 'io.signaltap.g2');
assert.equal(manifest.edition, '202601');
assert.equal(manifest.name, 'SignalTap');
assert.equal(manifest.min_sdk_version, '0.0.14');
assert.equal(manifest.permissions?.length, 2);

let env = {};
try { env = parse(readFileSync('.env')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const apiUrl = process.env.VITE_API_URL ?? env.VITE_API_URL;
const apiOrigin = apiUrl && new URL(apiUrl).origin;
if (apiOrigin) assert(manifest.permissions.find(permission => permission.name === 'network')?.whitelist.includes(apiOrigin));
const credentials = Object.entries({ ...env, ...process.env }).filter(([name, value]) =>
  /(?:_TOKEN|_API_KEY|_API_SECRET|_PRIVATE_KEY|^TELEGRAM_(?:CHAT_ID|OPERATOR_ID))$/.test(name) && value.length > 8);
function scan(bytes, label) {
  for (const [name, value] of credentials) assert(!bytes.includes(value), `${label} contains ${name}`);
  const text = bytes.toString('utf8');
  assert(!/\b\d{7,}:[A-Za-z0-9_-]{30,}\b/.test(text), `${label} contains a Telegram credential pattern`);
  assert(!/\b(?:hyperliquid|hypercore|hyperevm|viem|HL_PRIVATE_KEY|HL_ACCOUNT_ADDRESS)\b/i.test(text), `${label} contains a retired integration`);
}
scan(manifestBytes, manifestPath);
let apiOriginBundled = false;
for (const file of readdirSync('dist', { recursive: true, withFileTypes: true })) {
  assert(file.isFile() || file.isDirectory(), 'Unexpected package input type.');
  assert(!file.name.startsWith('.'), 'Unexpected hidden package input.');
  if (file.isFile()) {
    const path = join(file.parentPath, file.name);
    const bytes = readFileSync(path);
    scan(bytes, path);
    if (apiOrigin && file.name.endsWith('.js') && bytes.includes(apiOrigin)) apiOriginBundled = true;
  }
}
if (apiOrigin) assert(apiOriginBundled, 'The configured backend origin is missing from the built app.');

const result = JSON.parse(execFileSync(process.execPath, [
  'node_modules/@evenrealities/evenhub-cli/main.js', 'pack', manifestPath, 'dist', '-o', output, '--sdk-ver', '0.0.16', '--json',
], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
assert.equal(result.ok, true);
assert.equal(result.package_id, manifest.package_id);
assert.equal(result.min_app_version, '2.2.10');
const bytes = readFileSync(output);
assert.equal(bytes.subarray(0, 4).toString('ascii'), 'EHPK');
assert(bytes.length > 1000);
scan(bytes, output);
const report = { timestamp: new Date().toISOString(), artifact: output, bytes: bytes.length, magic: 'EHPK',
  sha256: createHash('sha256').update(bytes).digest('hex'), sdk: '0.0.16',
  ...(apiOrigin && { apiOrigin }),
  sourceManifestMinAppVersion: manifest.min_app_version, packagedMinAppVersion: result.min_app_version,
  officialCliAccepted: true, frontendCredentialScanPassed: true, retiredIntegrationScanPassed: true };
writeFileSync('artifacts/package-verification.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
