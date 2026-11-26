import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const target = process.env.VITE_G2_BUILD_TARGET || 'hosted';
const raw = process.env.VITE_API_BASE_URL;
const manifestPath = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'app.json');

if (!['local', 'hosted'].includes(target)) {
  throw new Error('VITE_G2_BUILD_TARGET must be local or hosted.');
}
if (!raw) {
  throw new Error('VITE_API_BASE_URL is required; production must never default to localhost.');
}

let api;
try {
  api = new URL(raw);
} catch {
  throw new Error('VITE_API_BASE_URL must be an absolute origin.');
}
if (api.origin !== raw || api.username || api.password || api.pathname !== '/' || api.search || api.hash) {
  throw new Error('VITE_API_BASE_URL must be an exact origin without credentials, path, query or fragment.');
}

const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(api.hostname);
if (target === 'hosted' && (api.protocol !== 'https:' || isLoopback)) {
  throw new Error('Hosted G2 builds require a non-loopback HTTPS API origin.');
}
if (target === 'local' && (api.protocol !== 'http:' || !isLoopback)) {
  throw new Error('Local G2 builds must use an explicit loopback HTTP API origin.');
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const network = manifest.permissions?.find((permission) => permission.name === 'network');
const whitelist = network?.whitelist;
if (!Array.isArray(whitelist) || whitelist.length !== 1 || whitelist[0] !== api.origin) {
  throw new Error('G2 app.json network whitelist must contain exactly VITE_API_BASE_URL origin.');
}

console.log('G2_BUILD_CONFIG=PASS');
console.log('G2_BUILD_TARGET=' + target.toUpperCase());
console.log('G2_API_ORIGIN=' + api.origin);
console.log('G2_MANIFEST_ORIGIN_MATCH=true');
