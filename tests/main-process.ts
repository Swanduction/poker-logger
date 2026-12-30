// The app as `pnpm start` runs it after the build, in its own process, for tests of what
// only the whole process shows: its settings, its output and its exit. Every process a
// test starts here is stopped when the test ends.
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';

const REPO = fileURLToPath(new URL('..', import.meta.url));

export interface MainProcess {
  /** Resolves with the URL main.ts says it listens on; rejects if it exits first. */
  url: Promise<string>;
  /** Resolves with the exit code (null when a signal ended it) and everything it printed. */
  exit: Promise<{ code: number | null; output: string }>;
  kill(signal: NodeJS.Signals): void;
  /** Resolves once it has printed `text`; never when it doesn't. */
  printed(text: string): Promise<void>;
}

/** Runs `node src/server/main.ts <args>` with only PATH and `env` in its environment. */
export function runMain(env: Record<string, string>, args: string[] = []): MainProcess {
  const child = spawn(process.execPath, ['src/server/main.ts', ...args], {
    cwd: REPO,
    env: { PATH: process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  let output = '';
  // 'close', not 'exit': by then everything it printed has been read.
  const exit = new Promise<{ code: number | null; output: string }>((resolve) =>
    child.on('close', (code) => resolve({ code, output })),
  );
  const url = new Promise<string>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      output += chunk;
      const found = /Listening on (http:\/\/\S+)/.exec(output)?.[1];
      if (found) resolve(found);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    void exit.then(({ code }) => reject(new Error(`main.ts exited ${code}:\n${output}`)));
  });
  const printed = (text: string) =>
    new Promise<void>((resolve) => {
      const look = () => {
        if (output.includes(text)) resolve();
      };
      child.stdout.on('data', look); // after onData, which adds to the output
      child.stderr.on('data', look);
      look();
    });
  url.catch(() => {}); // a test awaiting only `exit` expects `url` to fail
  return { url, exit, printed, kill: (signal) => child.kill(signal) };
}

/** Whether a TCP connection to `host`:`port` opens. */
export function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port, timeout: 2000 });
    const settle = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.on('connect', () => settle(true));
    socket.on('error', () => settle(false));
    socket.on('timeout', () => settle(false));
  });
}
