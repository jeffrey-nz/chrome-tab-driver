// A secret by name: the environment first, then NAME=value in ./.env. Never logged.
import fs from 'node:fs';
import path from 'node:path';
import { NavError } from './Targets.mjs';

export function readSecret(name, envFile = path.resolve('.env')) {
  if (process.env[name]) return process.env[name];
  try {
    for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
      const m = line.match(/^\s*(?:export\s+)?([\w.]+)\s*=\s*(.*?)\s*$/);
      if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* no .env */ }
  throw new NavError(`no ${name} in the environment or in ${envFile}`, 2);
}
