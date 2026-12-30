// A way to the server that can lose an answer: it passes everything on, but when told to, it
// closes the browser's connection once the server has answered the next write, instead of
// passing that answer back. Chrome then sends the request again by itself, if it had used
// that connection before.
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

export interface DroppingProxy {
  url: string;
  /** Loses the answer to the next add or edit. */
  loseNextAnswer(): void;
  /** How many answers were lost. */
  readonly lost: number;
  close(): Promise<void>;
}

export async function droppingProxy(to: string): Promise<DroppingProxy> {
  const { hostname, port } = new URL(to);
  const open = new Set<Socket>();
  let losing: 'no' | 'the next' | Socket = 'no';
  let lost = 0;
  const proxy = createServer((browser) => {
    const server = connect(Number(port), hostname);
    browser.on('data', (sent) => {
      if (losing === 'the next' && /^(POST|PUT) /.test(sent.toString('latin1'))) losing = browser;
      server.write(sent);
    });
    server.on('data', (answer) => {
      if (losing !== browser) {
        browser.write(answer);
        return;
      }
      losing = 'no';
      lost += 1;
      browser.destroy();
    });
    for (const [socket, other] of [[browser, server], [server, browser]] as const) {
      open.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => {
        open.delete(socket);
        other.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    loseNextAnswer: () => void (losing = 'the next'),
    get lost() {
      return lost;
    },
    close: () =>
      new Promise((resolve) => {
        proxy.close(() => resolve());
        for (const socket of open) socket.destroy();
      }),
  };
}
