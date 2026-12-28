/**
 * The hook commands from hooks/hooks.json, run the way the harness runs them,
 * through one subagent's life against a fake `dnsid`.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hooks = JSON.parse(readFileSync('hooks/hooks.json', 'utf8')).hooks;
const command = hooks.SubagentStart[0].hooks[0].command as string;

function hook(input: unknown, env: NodeJS.ProcessEnv) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'sh',
      ['-c', command],
      { env: { ...process.env, CLAUDE_PLUGIN_ROOT: process.cwd(), ...env } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin!.end(JSON.stringify(input));
  });
}

async function until(check: () => Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++)
    await new Promise((r) => setTimeout(r, 50));
}

describe('the provisioning hook command', () => {
  it('registers, scopes, and revokes one subagent identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dnsid-provision-'));
    const log = join(root, 'calls');
    await writeFile(log, '');
    const env = {
      DNSID_PROVISION: 'sandbox',
      DNSID_API_KEY: 'k',
      DNSID_PROVISION_STATE: join(root, 'state'),
      DNSID_BIN: join(process.cwd(), 'tests/provision/fixtures/fake-dnsid.sh'),
      FAKE_DNSID_LOG: log,
    };
    const ids = { session_id: 's', agent_id: 'a' };
    const config = join(root, 'state', 's', 'a', 'config');
    const status = () =>
      readFile(join(root, 'state', 's', 'a', 'status'), 'utf8').catch(() => '');

    const started = JSON.parse(
      await hook(
        { hook_event_name: 'SubagentStart', agent_type: 'Explore', ...ids },
        env,
      ),
    );
    expect(started.hookSpecificOutput.hookEventName).toBe('SubagentStart');
    await until(async () => (await status()) === 'ready\n');

    const scoped = JSON.parse(
      await hook(
        {
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'dnsid status' },
          ...ids,
        },
        env,
      ),
    );
    expect(scoped.hookSpecificOutput.updatedInput.command).toBe(
      `DNSID_CONFIG_DIR='${config}' dnsid status --domain 'a.sandbox.example'`,
    );

    expect(await hook({ hook_event_name: 'SubagentStop', ...ids }, env)).toBe('');
    expect(await status()).toBe('revoked\n');
    expect(await readFile(log, 'utf8')).toBe(
      `${config} init --env sandbox --output json\n${config} revoke --yes --reason owner_request --domain a.sandbox.example\n`,
    );
  }, 20_000);

  it('prints nothing and exits 0 when provisioning is off', async () => {
    expect(
      await hook(
        { hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a' },
        { DNSID_PROVISION: '' },
      ),
    ).toBe('');
  });
});
