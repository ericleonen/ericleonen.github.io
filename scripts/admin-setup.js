// npm run admin:setup
//
// Encrypts a GitHub token with your admin password and writes it to
// src/admin/credentials.json, which ships with the site. In the browser, the
// admin editor's password prompt decrypts it; the token then commits edits.
//
// Make the token at https://github.com/settings/personal-access-tokens/new :
//   - Repository access: only ericleonen/ericleonen.github.io
//   - Permissions: Contents → Read and write
//                  Actions  → Read-only (optional: lets the editor spot failed deploys)
//   - An expiration date. When it expires, make a new one and re-run this.
//
// The encrypted token is public, so anyone can try passwords against it
// offline. Use a long passphrase (several random words), not a short password.
//
// Non-interactive: ADMIN_TOKEN=… ADMIN_PASSWORD=… npm run admin:setup
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encryptSecret, decryptSecret } from '../src/admin/crypto.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../src/admin/credentials.json');
const MIN_PASSWORD = 16;

/** Reads a line from the terminal without echoing it. */
function ask(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error('Not a terminal: set ADMIN_TOKEN and ADMIN_PASSWORD instead.'));
    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          return resolve(input);
        }
        if (ch === '\u0003') process.exit(130); // Ctrl+C
        if (ch === '\u007f' || ch === '\b') input = input.slice(0, -1);
        else input += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const token = (process.env.ADMIN_TOKEN ?? await ask('GitHub token: ')).trim();
if (!token) throw new Error('No token given.');

let password = process.env.ADMIN_PASSWORD;
if (password === undefined) {
  password = await ask(`Admin password (${MIN_PASSWORD}+ characters): `);
  if ((await ask('Again: ')) !== password) {
    console.error('Passwords did not match.');
    process.exit(1);
  }
}
if (password.length < MIN_PASSWORD) {
  console.error(`Password must be at least ${MIN_PASSWORD} characters: the encrypted token is public.`);
  process.exit(1);
}

const blob = await encryptSecret(token, password);
if ((await decryptSecret(blob, password)) !== token) throw new Error('Round-trip check failed.');
writeFileSync(OUT, JSON.stringify(blob, null, 2) + '\n');

console.log(`Wrote ${OUT}`);
console.log('Commit it and push to master. Once deployed, press Ctrl+Shift+Alt+E on the home page.');
