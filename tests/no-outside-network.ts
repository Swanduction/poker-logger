// Set up before every fast test file: a connection to any host by name, other than
// localhost, fails. So no test can call Google, or anything else outside, by mistake.
//
// It doesn't cover an address given as numbers (127.0.0.1 is one), or a process that a test starts.
import { Socket } from 'node:net';

const connect = Socket.prototype.connect;

Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
  // node:net passes its own calls on as one array: [options, callback].
  const [first] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  const host = (first as { host?: string } | undefined)?.host ?? (typeof args[1] === 'string' ? args[1] : undefined);
  if (host && host !== 'localhost' && !/^[\d.]+$|:/.test(host)) {
    // On the next tick, as a real refusal would be: the caller is still setting the socket up.
    process.nextTick(() => this.destroy(new Error(`a fast test may not connect to ${host}`)));
    return this;
  }
  return Reflect.apply(connect, this, args) as Socket;
} as typeof connect;
