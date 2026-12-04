// Encrypted data files (eBay listings): JSON compressed (gzip), then AES-GCM 256 with a key from a password
// (PBKDF2-SHA256, 600,000 rounds). Same code in the GitHub Action (Node 22) and in the app (Safari 16.4+).
// Binary file: [1 byte version = 2][16 bytes salt][12 bytes iv][ciphertext]. The password is never in the repository.
const IT = 600000, VERSION = 2;
const keys = new Map();
async function keyOf(password, salt) {
  const id = password + '|' + salt.join(',');
  if (!keys.has(id)) {
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
    keys.set(id, await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: IT },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
  }
  return keys.get(id);
}
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

export async function seal(obj, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const zipped = await pipe(new TextEncoder().encode(JSON.stringify(obj)), new CompressionStream('gzip'));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyOf(password, salt), zipped));
  const out = new Uint8Array(29 + ct.length);
  out[0] = VERSION; out.set(salt, 1); out.set(iv, 17); out.set(ct, 29);
  return out;
}

// Throws when the password is wrong (AES-GCM checks it) or the file is not in this format.
export async function unseal(bytes, password) {
  bytes = new Uint8Array(bytes);
  if (bytes[0] !== VERSION) throw new Error('format');
  const zipped = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(17, 29) }, await keyOf(password, bytes.slice(1, 17)), bytes.subarray(29));
  return JSON.parse(new TextDecoder().decode(await pipe(new Uint8Array(zipped), new DecompressionStream('gzip'))));
}
