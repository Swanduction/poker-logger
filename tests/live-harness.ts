// A throwaway live copy for tests of scripts/live/: the real scripts and real git, on a
// small app in a local repo instead of this one, with `systemctl`, `loginctl` and, when a
// test asks, `git fetch` stood in for.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, onTestFinished, vi } from 'vitest';
import { LOGIN } from './harness.ts';
import { tempDir } from './temp-dir.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** A step's script that fails. */
export const FAILS = 'exit 3';
/**
 * A step's script that never ends and leaves processes at each depth: a child, a
 * grandchild that ignores SIGTERM and one in a session of its own whose parent has ended.
 */
export const HANGS = [
  'sh -c \'trap "" TERM; echo $$ >> "$LIVE_TEST_STATE/started"; while :; do sleep 1; done\' &',
  '(setsid sh -c \'echo $$ >> "$LIVE_TEST_STATE/started"; exec sleep 1000\' &)',
  'echo $$ >> "$LIVE_TEST_STATE/started"',
  'sleep 1000',
].join('\n');
const HANGING = 3; // the pids HANGS writes to `started`

/** The app in the local repo: answers its release's name, to the allowed login only. */
const APP = `
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
if (process.argv[2] !== '--live') throw new Error('not started as the live app');
const name = readFileSync('built', 'utf8');
if (name === 'crashes') process.exit(1);
createServer((req, res) => {
  if (name === 'silent') return;
  res.statusCode = req.headers['tailscale-user-login'] === process.env.POKER_LOGGER_LOGIN ? 200 : 403;
  res.end(name);
}).listen(Number(process.env.POKER_LOGGER_PORT), '127.0.0.1');
`;

export interface Run {
  code: number | null;
  output: string;
}

export interface RunningCommand {
  done: Promise<Run>;
  /** Signals the script alone, as a service manager or a closing terminal would. */
  signal(signal: NodeJS.Signals): void;
  /** Closes the reading end of its output, as `| head -1` does. */
  stopReading(): void;
  /** Kills the script and everything below it but the service at once, with SIGKILL. */
  killHard(): void;
}

export async function liveCopy() {
  const root = realpathSync(tempDir());
  const path = (...parts: string[]) => join(root, ...parts);
  const [bin, state, origin, dir] = ['bin', 'state', 'origin', 'live'].map((name) => path(name)) as [
    string, string, string, string,
  ];
  for (const folder of [bin, state, origin, path('home')]) mkdirSync(folder);
  const settings = path('settings', 'live.env');
  const port = await freePort();

  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: path('home'),
    XDG_CONFIG_HOME: path('config'),
    LIVE_TEST_STATE: state,
    POKER_LOGGER_LIVE_DIR: dir,
    POKER_LOGGER_LIVE_SETTINGS: settings,
    POKER_LOGGER_LIVE_SERVICE: 'poker-logger-test',
    POKER_LOGGER_LIVE_PORT: String(port),
    POKER_LOGGER_LIVE_REMOTE: origin,
  };

  const executable = (file: string, text: string) => {
    writeFileSync(file, `#!/bin/sh\n${text}\n`);
    chmodSync(file, 0o755);
  };
  executable(join(bin, 'systemctl'), `exec '${process.execPath}' '${join(REPO, 'tests/live-systemctl.ts')}' "$@"`);
  const setLinger = (linger: 'yes' | 'no') => executable(join(bin, 'loginctl'), `echo ${linger}`);
  setLinger('yes');

  const git = (...args: string[]) =>
    execFileSync('git', ['-C', origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      env: { PATH: process.env.PATH, HOME: path('home') },
      encoding: 'utf8',
    }).trim();
  git('init', '--quiet', '--initial-branch=main');

  /** Runs one of the scripts. */
  const start = (script: 'install' | 'update', args: string[] = [], extra: NodeJS.ProcessEnv = {}): RunningCommand => {
    const child = spawn(join(REPO, 'scripts/live', script), args, {
      env: { ...env, ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    onTestFinished(() => void child.kill('SIGKILL'));
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk));
    const killHard = () => {
      // Parents first, so that none sees a child end and goes on to its next step.
      for (const pid of [child.pid!, ...descendants(child.pid!)]) if (pid !== servicePid()) process.kill(pid, 'SIGKILL');
    };
    // 'exit', not 'close': a process it left running would hold its output open.
    const done = new Promise<Run>((resolve) => child.on('exit', (code) => setImmediate(() => resolve({ code, output }))));
    return { done, signal: (signal) => void child.kill(signal), stopReading: () => void child.stdout.destroy(), killHard };
  };

  const servicePid = () => (existsSync(join(state, 'pid')) ? Number(readFileSync(join(state, 'pid'), 'utf8')) : 0);
  const startedPids = () =>
    existsSync(join(state, 'started'))
      ? readFileSync(join(state, 'started'), 'utf8').trim().split('\n').map(Number)
      : [];
  onTestFinished(() => {
    for (const pid of [servicePid(), ...startedPids()]) if (pid && isRunning(pid)) process.kill(pid, 'SIGKILL');
  });

  return {
    dir,
    settings,
    unit: path('config', 'systemd', 'user', 'poker-logger-test.service'),
    port,
    setLinger,
    start,
    run: (...args: Parameters<typeof start>) => start(...args).done,

    /**
     * Commits an app to the remote's main and gives the commit. `name` is what it
     * answers; `crashes` exits at once and `silent` never answers.
     */
    commit(name: string, steps: { setup?: string; build?: string } = {}): string {
      const write = (file: string, text: string) => {
        mkdirSync(join(origin, file, '..'), { recursive: true });
        writeFileSync(join(origin, file), text);
      };
      write('package.json', JSON.stringify({ type: 'module', scripts: { build: 'sh ./build.sh' } }));
      write('build.sh', steps.build ?? `printf ${name} > built`);
      write('src/server/main.ts', APP);
      mkdirSync(join(origin, 'scripts'), { recursive: true });
      executable(join(origin, 'scripts/setup'), steps.setup ?? ':');
      git('add', '--all');
      git('commit', '--quiet', '--allow-empty', '-m', name);
      return git('rev-parse', 'HEAD');
    },
    git,

    /** Makes `git fetch` run this script instead; every other git command stays real. */
    replaceFetch(script: string): void {
      const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
      executable(join(bin, 'git'), `case " $* " in *" fetch "*)\n${script}\n;; esac\nexec '${real}' "$@"`);
    },

    /** What the live app answers the player, or null when it doesn't answer. */
    async answer(): Promise<string | null> {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/`, {
          headers: { 'tailscale-user-login': LOGIN },
          signal: AbortSignal.timeout(2000),
        });
        return res.ok ? await res.text() : null;
      } catch {
        return null;
      }
    },
    servicePid,
    serviceIsRunning: () => isRunning(servicePid()),
    systemctlCalls: () => readFileSync(join(state, 'calls'), 'utf8').trim().split('\n'),
    releases: () => readdirSync(join(dir, 'releases')).sort(),
    currentRelease: () => (existsSync(join(dir, 'current')) ? realpathSync(join(dir, 'current')) : null),

    /**
     * Makes git stop halfway through checking a release out, its first file unwritten,
     * until `letCheckoutGo`.
     */
    holdCheckout(): void {
      writeFileSync(join(dir, 'repo/.git/info/attributes'), '* filter=hold\n');
      const script = 'echo $$ >> "$LIVE_TEST_STATE/started"; exec sleep 1000';
      execFileSync('git', ['-C', join(dir, 'repo'), 'config', 'filter.hold.smudge', script]);
    },
    letCheckoutGo: () => writeFileSync(join(dir, 'repo/.git/info/attributes'), ''),
    /** Waits until something started by a test's own script is waiting. */
    held: () => vi.waitFor(() => expect(startedPids()).not.toHaveLength(0), 20_000),

    /** Waits until HANGS has started all its processes. */
    hanging: () => vi.waitFor(() => expect(startedPids()).toHaveLength(HANGING), 20_000),
    /** The processes HANGS started that still run. */
    leftRunning(): number[] {
      expect(startedPids()).toHaveLength(HANGING);
      return startedPids().filter(isRunning);
    },
  };
}

export type LiveCopy = Awaited<ReturnType<typeof liveCopy>>;

/** An installed live copy with its login set. */
export async function installed(): Promise<LiveCopy> {
  const live = await liveCopy();
  live.commit('empty');
  const { code, output } = await live.run('install');
  expect(code, output).toBe(0);
  writeFileSync(live.settings, `POKER_LOGGER_LOGIN=${LOGIN}\nPOKER_LOGGER_PORT=${live.port}\n`);
  return live;
}

/** A live copy running the release `first`. */
export async function running(): Promise<LiveCopy & { first: string }> {
  const live = await installed();
  const first = live.commit('first');
  const { code, output } = await live.run('update');
  expect(code, output).toBe(0);
  return { ...live, first };
}

/** What must not change while a new release isn't switched to. */
export const untouched = (live: LiveCopy) => ({
  pid: live.servicePid(),
  release: live.currentRelease(),
  releases: live.releases(),
});

/** The live processes below `pid`, parents first. */
function descendants(pid: number): number[] {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n');
  const pairs = rows.map((row) => row.trim().split(/\s+/).map(Number) as [number, number]);
  const found = [pid];
  for (const parent of found) found.push(...pairs.filter(([, ppid]) => ppid === parent).map(([child]) => child));
  return found.slice(1).filter(isRunning);
}

/** Whether a process runs; one that has ended and not been collected doesn't. */
function isRunning(pid: number): boolean {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
