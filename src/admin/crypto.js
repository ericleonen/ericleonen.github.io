// Password-based encryption for the GitHub token, shared by the browser editor
// and scripts/admin-setup.js. Uses WebCrypto only (works in Node 22 and browsers).
//
// The encrypted blob is public (it ships with the site), so the password is the
// only thing protecting the token from offline guessing: use a long passphrase.

const ITERATIONS = 600_000;

const toB64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** @returns {Promise<{version: 1, configured: true, iterations: number, salt: string, iv: string, ciphertext: string}>} */
export async function encryptSecret(secret, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, key, new TextEncoder().encode(secret),
  );
  return {
    version: 1,
    configured: true,
    iterations: ITERATIONS,
    salt: toB64(salt),
    iv: toB64(iv),
    ciphertext: toB64(ciphertext),
  };
}

/** Resolves to the secret, or rejects if the password is wrong. */
export async function decryptSecret(blob, password) {
  const key = await deriveKey(password, fromB64(blob.salt), blob.iterations);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(blob.iv) }, key, fromB64(blob.ciphertext),
  );
  return new TextDecoder().decode(plain);
}
