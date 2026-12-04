// Encrypted data files (eBay listings): AES-GCM 256, key from a password with PBKDF2-SHA256.
// Same code in the GitHub Action (Node 22) and in the app (Safari): only Web Crypto.
// File: { v: 1, it, salt, iv, ct } in base64. The password is never in the repository.
const IT = 600000;
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

const keys = new Map();
async function keyOf(password, salt, it) {
  const id = `${password}|${b64(salt)}|${it}`;
  if (!keys.has(id)) {
    const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
    keys.set(id, await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: it },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  }
  return keys.get(id);
}

export async function seal(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyOf(password, salt, IT), enc.encode(JSON.stringify(obj))));
  return { v: 1, it: IT, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}

// Throws when the password is wrong (AES-GCM checks it).
export async function unseal(file, password) {
  const key = await keyOf(password, unb64(file.salt), file.it);
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) }, key, unb64(file.ct))));
}
