import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const visualCss = await readFile(path.join(root, 'companion-visual.css'), 'utf8');
const baseCss = await readFile(path.join(root, 'setup.css'), 'utf8');

test('header icon controls are excluded from primary CTA button styling in every stylesheet', () => {
  for (const css of [visualCss, baseCss]) {
    assert.match(css, /button:not\([^)]*\.icon-button[^)]*\)\s*\{/);
    assert.match(css, /button:not\([^)]*\.icon-button[^)]*\):hover:enabled/);
  }
  assert.match(visualCss, /\.icon-button\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;[^}]*background:\s*transparent;/s);
});
