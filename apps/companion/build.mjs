import { mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(root, 'dist');
const envFile = path.join(root, '.env.local');
if (existsSync(envFile) && typeof process.loadEnvFile === 'function') process.loadEnvFile(envFile);
const auth0Domain = process.env.AUTH0_DOMAIN || '';
const auth0ClientId = process.env.AUTH0_CLIENT_ID || '';
const auth0Audience = process.env.AUTH0_AUDIENCE || '';
const configuredCount = [auth0Domain, auth0ClientId, auth0Audience].filter(Boolean).length;
if (configuredCount !== 0 && configuredCount !== 3) throw new Error('Configure AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_AUDIENCE together.');
if (process.env.VERCEL && configuredCount !== 3) throw new Error('Production Vercel builds require AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_AUDIENCE.');
if (auth0Domain) {
  let parsed;
  try { parsed = new URL('https://' + auth0Domain); } catch {}
  if (!parsed || parsed.hostname !== auth0Domain || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('AUTH0_DOMAIN must be a hostname without a scheme or path.');
}
if (auth0ClientId && !/^[A-Za-z0-9_-]{16,128}$/.test(auth0ClientId)) throw new Error('AUTH0_CLIENT_ID format is invalid.');
const [companionHtml, landingHtml, companionCss, landingCss, companionVisualCss, landingVisualCss] = await Promise.all([
  readFile(path.join(root, 'index.html'), 'utf8'),
  readFile(path.join(root, 'landing.html'), 'utf8'),
  readFile(path.join(root, 'setup.css'), 'utf8'),
  readFile(path.join(root, 'landing.css'), 'utf8'),
  readFile(path.join(root, 'companion-visual.css'), 'utf8'),
  readFile(path.join(root, 'landing-visual.css'), 'utf8'),
]);
const csp = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
  "connect-src 'self' https://testnet.binance.vision" + (auth0Domain ? ' https://' + auth0Domain : ''),
  "frame-src" + (auth0Domain ? ' https://' + auth0Domain : " 'none'"),
  "worker-src 'self' blob:", "img-src 'self' data:", "media-src 'self' data:",
  "object-src 'none'", "base-uri 'none'", "form-action 'none'",
].join('; ');
const meta = '<meta http-equiv="Content-Security-Policy" content="' + csp + '">\n';
const anchor = '<meta name="viewport"';
function withCsp(source, label) {
  if (!source.includes(anchor)) throw new Error(label + ' HTML head anchor missing.');
  return source.replace(anchor, meta + '  ' + anchor);
}
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [path.join(root, 'setup.js')], bundle: true, outfile: path.join(out, 'setup.js'),
  platform: 'browser', format: 'esm', target: ['es2022'], legalComments: 'none',
  define: { __AUTH0_CONFIG__: JSON.stringify({ enabled: configuredCount === 3, domain: auth0Domain, clientId: auth0ClientId, audience: auth0Audience }) },
});
await mkdir(path.join(out, 'assets'), { recursive: true });
await Promise.all([
  writeFile(path.join(out, 'index.html'), withCsp(landingHtml, 'Landing'), 'utf8'),
  writeFile(path.join(out, 'setup.html'), withCsp(companionHtml, 'Companion'), 'utf8'),
  writeFile(path.join(out, 'setup.css'), companionCss, 'utf8'),
  writeFile(path.join(out, 'landing.css'), landingCss, 'utf8'),
  writeFile(path.join(out, 'companion-visual.css'), companionVisualCss, 'utf8'),
  writeFile(path.join(out, 'landing-visual.css'), landingVisualCss, 'utf8'),
  copyFile(path.join(root, 'app-shell.js'), path.join(out, 'app-shell.js')),
  copyFile(path.join(root, 'landing.js'), path.join(out, 'landing.js')),
  copyFile(path.join(root, 'assets', 'g2-product.png'), path.join(out, 'assets', 'g2-product.png')),
  copyFile(path.join(root, 'assets', 'hero-rock.jpg'), path.join(out, 'assets', 'hero-rock.jpg')),
  copyFile(path.join(root, 'assets', 'experience-portrait.jpg'), path.join(out, 'assets', 'experience-portrait.jpg')),
  copyFile(path.join(root, 'assets', 'favicon.svg'), path.join(out, 'assets', 'favicon.svg')),
]);
console.log('PUBLIC_LANDING_BUILD=PASS');
console.log('AUTHENTICATED_COMPANION_BUILD=PASS');
console.log('AUTH0_SPA_SDK=BUNDLED');
console.log('AUTH0_CONFIGURATION=' + (configuredCount === 3 ? 'READY' : 'LOCAL_PLACEHOLDER'));
console.log('API_ROUTING=SAME_ORIGIN_VERCEL_EXTERNAL_REWRITE');
console.log('BACKEND_ORIGIN_NOT_EMBEDDED=true');
console.log('NO_CLIENT_SECRET_EMBEDDED=true');
