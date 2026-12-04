// Node side of js/listing-match.js (shared with the app and the Cloudflare Worker): loads the version names.
import { readFileSync } from 'node:fs';
import { setVersionAliases } from '../js/bulba-parse.js';

setVersionAliases(JSON.parse(readFileSync(new URL('../data/version-aliases.json', import.meta.url), 'utf8')));
export * from '../js/listing-match.js';
