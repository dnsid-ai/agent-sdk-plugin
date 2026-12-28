/**
 * One DNSid identity per subagent, for as long as the subagent runs. The
 * `dnsid` CLI registers it into a directory of its own, a subagent's `dnsid`
 * commands are pointed at that directory, and the identity is revoked when the
 * subagent stops. Off unless DNSID_PROVISION names a tier; registering needs
 * DNSID_API_KEY, the organization credential the CLI authenticates with.
 */
import { join } from 'node:path';
import type { HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';

export type Tier = 'sandbox' | 'live';
export type Status = 'registering' | 'ready' | 'failed' | 'revoked';

export interface HookEvent {
  hook_event_name: string;
  session_id?: string;
  agent_id?: string;
  agent_type?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
}

export interface ProvisionDeps {
  stateRoot: string;
  readStatus: (dir: string) => Promise<Status | undefined>;
  readDomain: (dir: string) => Promise<string | undefined>;
  prepare: (dir: string) => Promise<void>;
  startRegistration: (dir: string, args: string[]) => void;
  revoke: (dir: string) => Promise<void>;
  sessionDirs: (sessionDir: string) => Promise<string[]>;
  sleep: (ms: number) => Promise<void>;
}

const SAFE_ID = /^[A-Za-z0-9._-]{1,128}$/;
const DNSID_COMMAND = /^\s*dnsid(\s|$)/;
// These subcommands pick their agent from the organization's agent list, not
// from DNSID_CONFIG_DIR, so with more than one agent they need --domain.
const SERVER_RESOLVED =
  /^\s*dnsid\s+(?:status|verify|revoke|rotate|record\s+publish)(?=\s|$)/;
const NAMES_AGENT = /\s--?(?:domain|agent-id)(?:[\s=]|$)/;
const REGISTRATION_WAIT_MS = 20_000;
const POLL_MS = 500;

export function provisionTier(env: NodeJS.ProcessEnv): Tier | undefined {
  const tier = env.DNSID_PROVISION;
  if (!tier) return undefined;
  if (tier !== 'sandbox' && tier !== 'live') {
    throw new Error(`DNSID_PROVISION must be sandbox or live, not ${tier}`);
  }
  return tier;
}

// The CLI's own command for each tier; live claims a purchased domain from the
// organization's pool, so it needs a Live-eligible organization.
export function initArgs(tier: Tier): string[] {
  const env =
    tier === 'live' ? ['--env', 'production', '--tier', 'live'] : ['--env', 'sandbox'];
  return ['init', ...env, '--output', 'json'];
}

// The IDs come from the harness but become path segments.
export function agentDir(stateRoot: string, sessionId?: string, agentId?: string) {
  if (!sessionId || !agentId || !SAFE_ID.test(sessionId) || !SAFE_ID.test(agentId)) {
    return undefined;
  }
  return join(stateRoot, sessionId, agentId);
}

export async function onSubagentStart(
  event: HookEvent,
  env: NodeJS.ProcessEnv,
  deps: ProvisionDeps,
): Promise<HookJSONOutput | undefined> {
  const tier = provisionTier(env);
  if (!tier) return undefined;
  if (!env.DNSID_API_KEY)
    throw new Error('DNSID_PROVISION is set but DNSID_API_KEY is not');
  const dir = agentDir(deps.stateRoot, event.session_id, event.agent_id);
  if (!dir) return undefined;

  await deps.prepare(dir);
  deps.startRegistration(dir, initArgs(tier));

  return {
    hookSpecificOutput: {
      hookEventName: 'SubagentStart',
      additionalContext: `DNSid: you have your own ${tier} agent identity for this task, separate from the main session and other subagents. Your \`dnsid\` commands use it. It is revoked when you finish.`,
    },
  };
}

// Only `dnsid` commands are rewritten, so permission rules for every other
// command still match as written. The main session has no agent_id.
export async function onPreToolUse(
  event: HookEvent,
  deps: ProvisionDeps,
): Promise<HookJSONOutput | undefined> {
  const command = event.tool_input?.command;
  if (event.tool_name !== 'Bash' || typeof command !== 'string') return undefined;
  if (!DNSID_COMMAND.test(command)) return undefined;
  const dir = agentDir(deps.stateRoot, event.session_id, event.agent_id);
  if (!dir) return undefined;

  const status = await waitForRegistration(dir, deps);
  if (status === undefined) return undefined;
  if (status !== 'ready') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: `DNSid: your identity is not available (${status}); this command runs without it.`,
      },
    };
  }

  const domain = await deps.readDomain(dir);
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: {
        ...event.tool_input,
        command: `DNSID_CONFIG_DIR=${shellQuote(join(dir, 'config'))} ${withDomain(command, domain)}`,
      },
    },
  };
}

// Inserts --domain right after the subcommand, unless the command names an
// agent itself. Only the command's first `dnsid` call is changed.
export function withDomain(command: string, domain?: string) {
  const match = SERVER_RESOLVED.exec(command);
  if (!domain || !match || NAMES_AGENT.test(command)) return command;
  const end = match[0].length;
  return `${command.slice(0, end)} --domain ${shellQuote(domain)}${command.slice(end)}`;
}

export async function onSubagentStop(event: HookEvent, deps: ProvisionDeps) {
  const dir = agentDir(deps.stateRoot, event.session_id, event.agent_id);
  if (!dir) return;
  await waitForRegistration(dir, deps);
  await deps.revoke(dir);
}

// Anything a missed SubagentStop left behind.
export async function onSessionEnd(event: HookEvent, deps: ProvisionDeps) {
  const sessionId = event.session_id;
  if (!sessionId || !SAFE_ID.test(sessionId)) return;
  const dirs = await deps.sessionDirs(join(deps.stateRoot, sessionId));
  await Promise.all(dirs.map((dir) => deps.revoke(dir)));
}

export async function waitForRegistration(dir: string, deps: ProvisionDeps) {
  let status = await deps.readStatus(dir);
  for (
    let waited = 0;
    status === 'registering' && waited < REGISTRATION_WAIT_MS;
    waited += POLL_MS
  ) {
    await deps.sleep(POLL_MS);
    status = await deps.readStatus(dir);
  }
  return status;
}

export function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
