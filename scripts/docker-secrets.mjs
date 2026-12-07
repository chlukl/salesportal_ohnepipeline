#!/usr/bin/env node
/**
 * Creates the Docker secrets in ./secrets/ that docker-compose.yml needs (docs/DOCKER.md).
 * Generates session secret, token key and DB password once; existing files are never overwritten.
 * The Claude and Vera keys start empty (AI / transcripts simulated) – put the key into the file when it is available.
 * The Entra certificate is not copied here: compose reads it from ENTRA_CLIENT_CERT_PATH / ENTRA_CLIENT_KEY_PATH.
 *
 *   node scripts/docker-secrets.mjs
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'secrets');
mkdirSync(dir, { recursive: true });

const files = {
  'session_secret.txt': () => randomBytes(48).toString('base64url'),
  'token_enc_key.txt': () => randomBytes(32).toString('base64'),
  'db_password.txt': () => randomBytes(24).toString('base64url'),
  'anthropic_api_key.txt': () => '',
  'vera_api_key.txt': () => '',
};

for (const [name, make] of Object.entries(files)) {
  const file = path.join(dir, name);
  if (existsSync(file)) {
    console.log(`vorhanden  secrets/${name}`);
    continue;
  }
  // Default file mode: the container user (node, uid 1000) must be able to read the mounted file.
  writeFileSync(file, make());
  console.log(`angelegt   secrets/${name}`);
}
