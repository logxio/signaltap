import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { parse } from 'dotenv';
const output = 'artifacts/signaltap-0.1.0.ehpk';
const manifest = JSON.parse(readFileSync('app/app.json', 'utf8'));
assert.equal(manifest.package_id, 'io.signaltap.g2'); assert.equal(manifest.edition, '202601');
assert.equal(manifest.name, 'SignalTap'); assert.equal(manifest.min_sdk_version, '0.0.14');
assert(Array.isArray(manifest.permissions)); assert.equal(manifest.permissions.length, 2);
const compiled = readdirSync('dist/assets').map(file => readFileSync(`dist/assets/${file}`, 'utf8')).join('\n');
try {
  const env = parse(readFileSync('.env'));
  for (const [name, value] of Object.entries(env)) if (/(?:KEY|TOKEN)$/.test(name) && value.length > 8) assert(!compiled.includes(value), `${name} appeared in the frontend build`);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const result = JSON.parse(execFileSync(process.execPath, ['node_modules/@evenrealities/evenhub-cli/main.js', 'pack', 'app/app.json', 'dist', '-o', output, '--sdk-ver', '0.0.16', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
assert.equal(result.ok, true); assert.equal(result.package_id, manifest.package_id); assert.equal(result.min_app_version, '2.2.10');
const bytes = readFileSync(output); assert.equal(bytes.subarray(0, 4).toString('ascii'), 'EHPK'); assert(bytes.length > 1000);
const report = { timestamp: new Date().toISOString(), artifact: output, bytes: bytes.length, magic: 'EHPK', sha256: createHash('sha256').update(bytes).digest('hex'), sdk: '0.0.16', sourceManifestMinAppVersion: manifest.min_app_version, packagedMinAppVersion: result.min_app_version, officialCliAccepted: result.ok, frontendCredentialScanPassed: true };
writeFileSync('artifacts/package-verification.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
