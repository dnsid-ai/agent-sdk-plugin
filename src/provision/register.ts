/**
 * The detached registration worker: `register.js <dir> <dnsid> <args...>`.
 * Runs `dnsid init` into `<dir>/config` and records the outcome in
 * `<dir>/status`. The CLI's output is kept beside it for an operator.
 */
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { setStatus } from './state.ts';

const [dir, bin, ...args] = process.argv.slice(2);

try {
  const { stdout } = await promisify(execFile)(bin!, args, {
    env: { ...process.env, DNSID_CONFIG_DIR: join(dir!, 'config') },
  });
  await writeFile(join(dir!, 'init.json'), stdout);
  await setStatus(dir!, 'ready');
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  await writeFile(join(dir!, 'init.err'), message);
  await setStatus(dir!, 'failed');
}
