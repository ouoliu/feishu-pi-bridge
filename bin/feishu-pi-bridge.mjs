#!/usr/bin/env node
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const candidates = [
  join(__dirname, '../dist/index.js'),
  join(__dirname, '../../dist/index.js'),
  join(process.cwd(), 'dist/index.js'),
];

let started = false;
for (const path of candidates) {
  if (existsSync(path)) {
    // index.js auto-invokes main() at module load time and sets up
    // its own setInterval for polling + WebSocket subscription. We
    // just need to keep the event loop alive after import.
    //
    // Windows fix: absolute paths like "C:\path\dist\index.js" are
    // not valid ESM URLs (parsed as protocol 'c:'), so wrap with
    // file:///.
    const fileUrl = new URL('file:///' + path.replace(/\\/g, '/'));
    await import(fileUrl.href);
    started = true;
    break;
  }
}

if (!started) {
  console.error('ç’‡å³°åŽ›æ©æ„¯í²¡í²Œ: npm run build');
  process.exit(1);
}

// Park a no-op interval so Node.js does not exit even if every other
// timer in the bridge has been unref()'d. This is essential when
// stdout is redirected (background mode) and there are no I/O handles
// keeping the loop warm.
setInterval(() => {}, 60_000);