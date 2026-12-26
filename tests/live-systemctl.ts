// Stands in for `systemctl --user` in the live scripts' tests, so they need no service
// manager. It reads the real unit file `install` wrote and starts what it says, the way
// systemd would, but restarts nothing after a crash. tests/live-harness.ts puts it on PATH.
//
// LIVE_TEST_HOLD_RESTART, part of a release folder's name, makes a restart that would start
// that release wait for ever before it does anything, so that a test can kill it there.
// LIVE_TEST_REFUSE is a verb it fails.
//
// LIVE_TEST_STATE is a folder for its state: `calls` (one line per call), `pid` (the
// service's process), `log` (what the service printed) and `started` (the pid of a restart
// that waits).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const state = process.env.LIVE_TEST_STATE!;
const pidFile = join(state, 'pid');
const [scope, verb, ...rest] = process.argv.slice(2);
if (scope !== '--user') throw new Error('only the user manager may be used');
const service = rest.at(-1);
appendFileSync(join(state, 'calls'), `${[verb, ...rest].join(' ')}\n`);
if (verb === process.env.LIVE_TEST_REFUSE) throw new Error(`refused to ${verb}`);

/** The service's process, or 0 when it isn't running; a zombie isn't. */
function mainPid(): number {
  if (!existsSync(pidFile)) return 0;
  const pid = readFileSync(pidFile, 'utf8');
  try {
    return /\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')) ? 0 : Number(pid);
  } catch {
    return 0;
  }
}

async function stop(): Promise<void> {
  const pid = mainPid();
  if (pid) process.kill(pid, 'SIGTERM');
  while (mainPid()) await sleep(10);
}

/** Reads a setting of the unit file. */
function value(name: string): string {
  const unit = readFileSync(join(process.env.XDG_CONFIG_HOME!, 'systemd', 'user', `${service}.service`), 'utf8');
  const found = new RegExp(`^${name}=(.*)$`, 'm').exec(unit)?.[1];
  if (found === undefined) throw new Error(`the unit has no ${name}`);
  return found;
}

async function holdIfAsked(): Promise<void> {
  const release = process.env.LIVE_TEST_HOLD_RESTART;
  if (!release || !realpathSync(value('WorkingDirectory')).includes(release)) return;
  appendFileSync(join(state, 'started'), `${process.pid}\n`);
  await sleep(1_000_000);
}

function start(): void {
  if (!existsSync(value('ConditionPathExists'))) return;
  const [command, ...args] = value('ExecStart').split(' ');
  const log = openSync(join(state, 'log'), 'a');
  const child = spawn(command!, args, {
    cwd: value('WorkingDirectory'),
    env: parseEnv(readFileSync(value('EnvironmentFile'), 'utf8')) as NodeJS.ProcessEnv,
    detached: true,
    stdio: ['ignore', log, log],
  });
  writeFileSync(pidFile, String(child.pid));
  child.unref();
}

switch (verb) {
  case 'daemon-reload':
  case 'enable':
    break;
  case 'restart':
    await holdIfAsked();
    await stop();
    start();
    break;
  case 'stop':
    await stop();
    break;
  case 'show':
    console.log(mainPid());
    break;
  default:
    throw new Error(`not an expected systemctl command: ${verb}`);
}
