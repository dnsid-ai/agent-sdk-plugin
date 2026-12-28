/** The state on disk and the CLI calls, against a fake `dnsid`. */
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  dnsidBin,
  prepare,
  readDomain,
  readStatus,
  revoke,
  sessionDirs,
  setStatus,
  stateRoot,
} from '../../src/provision/state.ts';

const fake = join(process.cwd(), 'tests/provision/fixtures/fake-dnsid.sh');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dnsid-provision-'));
  const log = join(root, 'calls');
  await writeFile(log, '');
  return { root, log, env: { ...process.env, DNSID_BIN: fake, FAKE_DNSID_LOG: log } };
}

describe('stateRoot', () => {
  it('prefers DNSID_PROVISION_STATE, then the plugin data directory', () => {
    expect(stateRoot({ DNSID_PROVISION_STATE: '/x' })).toBe('/x');
    expect(stateRoot({ CLAUDE_PLUGIN_DATA: '/data' })).toBe('/data/subagents');
  });
});

describe('dnsidBin', () => {
  it('runs dnsid from PATH unless DNSID_BIN says otherwise', () => {
    expect(dnsidBin({})).toBe('dnsid');
    expect(dnsidBin({ DNSID_BIN: '/bin/x' })).toBe('/bin/x');
  });
});

describe('prepare and readStatus', () => {
  it('makes a private config directory and marks it registering', async () => {
    const { root } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    expect(await readStatus(dir)).toBe('registering');
    expect((await stat(join(dir, 'config'))).mode & 0o777).toBe(0o700);
    expect(await readStatus(join(root, 'missing'))).toBeUndefined();
  });
});

describe('setStatus', () => {
  it('writes the status file', async () => {
    const { root } = await fixture();
    await setStatus(root, 'failed');
    expect(await readFile(join(root, 'status'), 'utf8')).toBe('failed\n');
  });
});

const INIT = '{"domain":"a.sandbox.example","status":"PENDING"}';

describe('readDomain', () => {
  it('reads the domain init registered, and nothing from a missing or odd file', async () => {
    const { root } = await fixture();
    expect(await readDomain(root)).toBeUndefined();
    await writeFile(join(root, 'init.json'), '{"domain":"a b; rm -rf /"}');
    expect(await readDomain(root)).toBeUndefined();
    await writeFile(join(root, 'init.json'), INIT);
    expect(await readDomain(root)).toBe('a.sandbox.example');
  });
});

describe('revoke', () => {
  it('revokes its own domain in the subagent directory, then deletes the key', async () => {
    const { root, log, env } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    await writeFile(join(dir, 'init.json'), INIT);
    await setStatus(dir, 'ready');
    await revoke(env)(dir);
    expect(await readFile(log, 'utf8')).toBe(
      `${join(dir, 'config')} revoke --yes --reason owner_request --domain a.sandbox.example\n`,
    );
    expect(await readStatus(dir)).toBe('revoked');
    await expect(stat(join(dir, 'config'))).rejects.toThrow();
  });

  it('keeps the key when the revoke fails, so it can be retried', async () => {
    const { root, env } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    await writeFile(join(dir, 'init.json'), INIT);
    await setStatus(dir, 'ready');
    await expect(revoke({ ...env, FAKE_REVOKE_FAIL: '1' })(dir)).rejects.toThrow();
    expect(await readStatus(dir)).toBe('ready');
    expect((await stat(join(dir, 'config'))).isDirectory()).toBe(true);
  });

  it('finishes when the revoke fails because the agent is revoked already', async () => {
    const { root, log, env } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    await writeFile(join(dir, 'init.json'), INIT);
    await setStatus(dir, 'ready');
    await revoke({ ...env, FAKE_REVOKE_FAIL: '1', FAKE_STATUS: 'REVOKED' })(dir);
    expect(await readFile(log, 'utf8')).toContain(
      `${join(dir, 'config')} status --domain a.sandbox.example --output json\n`,
    );
    expect(await readStatus(dir)).toBe('revoked');
    await expect(stat(join(dir, 'config'))).rejects.toThrow();
  });

  it('keeps the key when the revoke fails and the agent is still active', async () => {
    const { root, env } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    await writeFile(join(dir, 'init.json'), INIT);
    await setStatus(dir, 'ready');
    await expect(
      revoke({ ...env, FAKE_REVOKE_FAIL: '1', FAKE_STATUS: 'READY' })(dir),
    ).rejects.toThrow();
    expect(await readStatus(dir)).toBe('ready');
    expect((await stat(join(dir, 'config'))).isDirectory()).toBe(true);
  });

  it('keeps the key when no domain was recorded, rather than revoke blind', async () => {
    const { root, log, env } = await fixture();
    const dir = join(root, 's', 'a');
    await prepare(dir);
    await setStatus(dir, 'ready');
    await expect(revoke(env)(dir)).rejects.toThrow(/no registered domain/);
    expect(await readFile(log, 'utf8')).toBe('');
    expect(await readStatus(dir)).toBe('ready');
  });
});

describe('sessionDirs', () => {
  it('lists the subagent directories of a session, and none for a missing one', async () => {
    const { root } = await fixture();
    await prepare(join(root, 's', 'a'));
    expect(await sessionDirs(join(root, 's'))).toEqual([join(root, 's', 'a')]);
    expect(await sessionDirs(join(root, 'none'))).toEqual([]);
  });
});
