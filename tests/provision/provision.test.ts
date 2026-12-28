/** The provisioning decisions, with the disk and the CLI injected. */
import { describe, expect, it, vi } from 'vitest';

import {
  agentDir,
  initArgs,
  onPreToolUse,
  onSessionEnd,
  onSubagentStart,
  onSubagentStop,
  provisionTier,
  shellQuote,
  waitForRegistration,
  withDomain,
  type ProvisionDeps,
  type Status,
} from '../../src/provision/provision.ts';

function deps(statuses: (Status | undefined)[] = ['ready']): ProvisionDeps {
  const queue = [...statuses];
  return {
    stateRoot: '/state',
    readStatus: vi.fn(async () => (queue.length > 1 ? queue.shift() : queue[0])),
    readDomain: vi.fn(async () => 'a.sandbox.example'),
    prepare: vi.fn(async () => {}),
    startRegistration: vi.fn(),
    revoke: vi.fn(async () => {}),
    sessionDirs: vi.fn(async () => ['/state/s/a', '/state/s/b']),
    sleep: vi.fn(async () => {}),
  };
}

const bash = (command: string, agent_id: string | null = 'a') => ({
  hook_event_name: 'PreToolUse',
  session_id: 's',
  agent_id: agent_id ?? undefined,
  tool_name: 'Bash',
  tool_input: { command, description: 'd', timeout: 5000 },
});

describe('provisionTier', () => {
  it('is off when unset, names a tier when set, and rejects anything else', () => {
    expect(provisionTier({})).toBeUndefined();
    expect(provisionTier({ DNSID_PROVISION: 'live' })).toBe('live');
    expect(() => provisionTier({ DNSID_PROVISION: 'prod' })).toThrow(/sandbox or live/);
  });
});

describe('initArgs', () => {
  it('registers sandbox by default and live as a production live agent', () => {
    expect(initArgs('sandbox')).toEqual(['init', '--env', 'sandbox', '--output', 'json']);
    expect(initArgs('live')).toEqual([
      'init',
      '--env',
      'production',
      '--tier',
      'live',
      '--output',
      'json',
    ]);
  });
});

describe('agentDir', () => {
  it('joins safe IDs and refuses anything that could leave the state root', () => {
    expect(agentDir('/state', 's1', 'a1')).toBe('/state/s1/a1');
    expect(agentDir('/state', 's1', '../../etc')).toBeUndefined();
    expect(agentDir('/state', undefined, 'a1')).toBeUndefined();
  });
});

describe('onSubagentStart', () => {
  const start = { hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a' };

  it('starts a registration and tells the subagent', async () => {
    const d = deps();
    const output = await onSubagentStart(
      start,
      { DNSID_PROVISION: 'sandbox', DNSID_API_KEY: 'k' },
      d,
    );
    expect(d.startRegistration).toHaveBeenCalledWith('/state/s/a', initArgs('sandbox'));
    expect(output).toMatchObject({
      hookSpecificOutput: {
        additionalContext: expect.stringMatching(/own sandbox agent identity/),
      },
    });
  });

  it('does nothing when provisioning is off, and fails without an API key', async () => {
    const d = deps();
    expect(await onSubagentStart(start, {}, d)).toBeUndefined();
    await expect(
      onSubagentStart(start, { DNSID_PROVISION: 'sandbox' }, d),
    ).rejects.toThrow(/DNSID_API_KEY/);
    expect(d.startRegistration).not.toHaveBeenCalled();
  });
});

describe('onPreToolUse', () => {
  it("points a subagent's dnsid command at its own identity and keeps the other fields", async () => {
    const output = await onPreToolUse(
      bash('dnsid token --audience https://rp.example'),
      deps(),
    );
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        updatedInput: {
          command:
            "DNSID_CONFIG_DIR='/state/s/a/config' dnsid token --audience https://rp.example",
          description: 'd',
          timeout: 5000,
        },
      },
    });
  });

  it('names its own domain for a subcommand that picks from the organization', async () => {
    const output = await onPreToolUse(bash('dnsid status --output json | jq .'), deps());
    expect(output?.hookSpecificOutput).toMatchObject({
      updatedInput: {
        command:
          "DNSID_CONFIG_DIR='/state/s/a/config' dnsid status --domain 'a.sandbox.example' --output json | jq .",
      },
    });
  });

  it('leaves other commands, the main session and unknown subagents alone', async () => {
    expect(await onPreToolUse(bash('git status'), deps())).toBeUndefined();
    expect(await onPreToolUse(bash('dnsidx status'), deps())).toBeUndefined();
    expect(await onPreToolUse(bash('dnsid status', null), deps())).toBeUndefined();
    expect(await onPreToolUse(bash('dnsid status'), deps([undefined]))).toBeUndefined();
  });

  it('tells the subagent when its identity failed, without rewriting', async () => {
    const output = await onPreToolUse(bash('dnsid status'), deps(['failed']));
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext:
          'DNSid: your identity is not available (failed); this command runs without it.',
      },
    });
  });
});

describe('onSubagentStop', () => {
  it('revokes the identity once registration has finished', async () => {
    const d = deps(['registering', 'ready']);
    await onSubagentStop(
      { hook_event_name: 'SubagentStop', session_id: 's', agent_id: 'a' },
      d,
    );
    expect(d.sleep).toHaveBeenCalledOnce();
    expect(d.revoke).toHaveBeenCalledWith('/state/s/a');
  });
});

describe('onSessionEnd', () => {
  it('revokes every subagent identity left in the session', async () => {
    const d = deps();
    await onSessionEnd({ hook_event_name: 'SessionEnd', session_id: 's' }, d);
    expect(d.revoke).toHaveBeenCalledTimes(2);
  });
});

describe('waitForRegistration', () => {
  it('gives up after 20 seconds of registering', async () => {
    const d = deps(['registering']);
    expect(await waitForRegistration('/state/s/a', d)).toBe('registering');
    expect(d.sleep).toHaveBeenCalledTimes(40);
  });
});

describe('withDomain', () => {
  it('adds --domain to the subcommands that resolve on the server', () => {
    for (const sub of ['status', 'verify', 'revoke --yes', 'rotate', 'record publish']) {
      expect(withDomain(`dnsid ${sub}`, 'a.example')).toBe(
        `dnsid ${sub.split(' --')[0]} --domain 'a.example'${sub.includes(' --') ? ' --yes' : ''}`,
      );
    }
  });

  it('leaves alone commands that name an agent, use local config, or have no domain', () => {
    expect(withDomain('dnsid status --domain b.example', 'a.example')).toBe(
      'dnsid status --domain b.example',
    );
    expect(withDomain('dnsid status --agent-id=x', 'a.example')).toBe(
      'dnsid status --agent-id=x',
    );
    expect(withDomain('dnsid token --audience x', 'a.example')).toBe(
      'dnsid token --audience x',
    );
    expect(withDomain('dnsid record verify b.example', 'a.example')).toBe(
      'dnsid record verify b.example',
    );
    expect(withDomain('dnsid statusx', 'a.example')).toBe('dnsid statusx');
    expect(withDomain('dnsid status', undefined)).toBe('dnsid status');
  });
});

describe('shellQuote', () => {
  it('quotes a path with spaces and single quotes for sh', () => {
    expect(shellQuote("/a b/it's")).toBe(`'/a b/it'\\''s'`);
  });
});
