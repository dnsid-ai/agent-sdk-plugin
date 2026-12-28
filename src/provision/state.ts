/**
 * The provisioning state on disk, one directory per session and subagent:
 * `status`; `init.json`, what `dnsid init` printed, which names the domain;
 * and `config/`, the subagent's DNSID_CONFIG_DIR with its private key.
 * Directories are 0700. The key is deleted once the identity is revoked.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ProvisionDeps, Status } from './provision.ts';

const run = promisify(execFile);
const REVOKE_ARGS = ['revoke', '--yes', '--reason', 'owner_request'];
const DOMAIN = /^[A-Za-z0-9.-]{1,253}$/;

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

// The domain `dnsid init` registered, from the JSON it printed.
export async function readDomain(dir: string): Promise<string | undefined> {
  try {
    const { domain } = JSON.parse(await readFile(join(dir, 'init.json'), 'utf8'));
    return typeof domain === 'string' && DOMAIN.test(domain) ? domain : undefined;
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

// A failed revoke keeps the key, so a later SessionEnd can retry it, unless
// the agent is revoked already: a subagent may revoke itself with another
// reason, and the server refuses a second revoke whose reason differs.
export function revoke(env: NodeJS.ProcessEnv) {
  return async (dir: string) => {
    const status = await readStatus(dir);
    if (status !== 'ready') {
      if (status === 'failed')
        await rm(join(dir, 'config'), { recursive: true, force: true });
      return;
    }
    // Without --domain, revoke refuses once the organization has a second agent.
    const domain = await readDomain(dir);
    if (!domain) throw new Error(`no registered domain in ${dir}; key kept`);
    const config = join(dir, 'config');
    const options = { env: { ...env, DNSID_CONFIG_DIR: config } };
    try {
      await run(dnsidBin(env), [...REVOKE_ARGS, '--domain', domain], options);
    } catch (error) {
      if (!(await isRevoked(dnsidBin(env), domain, options))) throw error;
    }
    await rm(config, { recursive: true, force: true });
    await setStatus(dir, 'revoked');
  };
}

async function isRevoked(
  bin: string,
  domain: string,
  options: { env: NodeJS.ProcessEnv },
) {
  try {
    const { stdout } = await run(
      bin,
      ['status', '--domain', domain, '--output', 'json'],
      options,
    );
    return JSON.parse(stdout).status === 'REVOKED';
  } catch {
    return false;
  }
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
    readDomain,
    prepare,
    startRegistration: startRegistration(env),
    revoke: revoke(env),
    sessionDirs,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
