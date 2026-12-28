/**
 * Hook entry point for SubagentStart, PreToolUse, SubagentStop and
 * SessionEnd. None of these may stop the session over provisioning, so a
 * failure is reported on stderr and, where the event allows, as context.
 */
import { text } from 'node:stream/consumers';

try {
  const [provision, { provisionDeps }, stdin] = await Promise.all([
    import('./provision.ts'),
    import('./state.ts'),
    text(process.stdin),
  ]);
  const event = JSON.parse(stdin) as import('./provision.ts').HookEvent;
  const deps = provisionDeps(process.env);

  const output =
    event.hook_event_name === 'SubagentStart'
      ? await provision.onSubagentStart(event, process.env, deps)
      : event.hook_event_name === 'PreToolUse'
        ? await provision.onPreToolUse(event, deps)
        : event.hook_event_name === 'SubagentStop'
          ? await provision.onSubagentStop(event, deps)
          : event.hook_event_name === 'SessionEnd'
            ? await provision.onSessionEnd(event, deps)
            : undefined;
  if (output) process.stdout.write(JSON.stringify(output));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`DNSid: subagent identity: ${message}`);
}
