/**
 * The provisioning state on disk, one directory per session and subagent:
 * `status`, and `config/`, the subagent's DNSID_CONFIG_DIR with its private
 * key. Directories are 0700. The key is deleted once the identity is revoked.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ProvisionDeps, Status } from './provision.ts';

const run = promisify(execFile);
const REVOKE_ARGS = ['revoke', '--yes', '--reason', 'owner_request'];

export function stateRoot(env: NodeJS.ProcessEnv) {
  return (
    env.DNSID_PROVISION_STATE ??
    join(env.CLAUDE_PLUGIN_DATA ?? join(homedir(), '.dnsid'), 'subagents')
  );
}

export const dnsidBin = (env: NodeJS.ProcessEnv) => env.DNSID_BIN ?? 'dnsid';

export async function readStatus(dir: string): Promise<Status | undefined> {
  try {
    return (await readFile(join(dir, 'status'), 'utf8')).trim() as Status;
  } catch {
    return undefined;
  }
}

export async function setStatus(dir: string, status: Status) {
  await writeFile(join(dir, 'status'), `${status}\n`);
}

export async function prepare(dir: string) {
  await mkdir(join(dir, 'config'), { recursive: true, mode: 0o700 });
  await setStatus(dir, 'registering');
}

// Detached, so the subagent starts at once; registration takes seconds.
export function startRegistration(env: NodeJS.ProcessEnv) {
  return (dir: string, args: string[]) => {
    const worker = new URL('./register.js', import.meta.url).pathname;
    spawn(process.execPath, [worker, dir, dnsidBin(env), ...args], {
      detached: true,
      stdio: 'ignore',
      env,
    }).unref();
  };
}

// A failed revoke keeps the key, so a later SessionEnd can retry it.
export function revoke(env: NodeJS.ProcessEnv) {
  return async (dir: string) => {
    const status = await readStatus(dir);
    if (status !== 'ready') {
      if (status === 'failed')
        await rm(join(dir, 'config'), { recursive: true, force: true });
      return;
    }
    const config = join(dir, 'config');
    await run(dnsidBin(env), REVOKE_ARGS, { env: { ...env, DNSID_CONFIG_DIR: config } });
    await rm(config, { recursive: true, force: true });
    await setStatus(dir, 'revoked');
  };
}

export async function sessionDirs(sessionDir: string) {
  try {
    const entries = await readdir(sessionDir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => join(sessionDir, e.name));
  } catch {
    return [];
  }
}

export function provisionDeps(env: NodeJS.ProcessEnv): ProvisionDeps {
  return {
    stateRoot: stateRoot(env),
    readStatus,
    prepare,
    startRegistration: startRegistration(env),
    revoke: revoke(env),
    sessionDirs,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
