// The two checks every request passes before anything else sees it, each refusing with
// 403: who is asking, and, for a write, whether this app's own page sent it.
//
// Who is asking comes from the header Tailscale Serve sets. That is safe to trust only
// because the server listens on 127.0.0.1 alone
// (docs/adr/0002-hosted-on-the-players-pc-through-tailscale.md).
import type { RequestListener } from 'node:http';
import type { Context, MiddlewareHandler } from 'hono';

/** The header Tailscale Serve puts the signed-in account in, replacing any a client sent. */
const LOGIN_HEADER = 'tailscale-user-login';
const REFUSED = 'Access refused: this app is open only to its owner’s Tailscale account.';

export interface Access {
  /** The one account let in, exactly as Tailscale names it. */
  login?: string;
  /**
   * Development only: also lets in a request with no login header, as from a browser on
   * this PC. main.ts allows it only with the fake sheet.
   */
  devLogin?: boolean;
}

/**
 * Lets through only the allowed account. It stands before Hono, which answers a request it
 * can't read, such as one with a Host that makes no sense, before any middleware sees it.
 */
export function requireLogin({ login, devLogin = false }: Access, next: RequestListener): RequestListener {
  return (req, res) => {
    const asking = req.headers[LOGIN_HEADER];
    const allowed = asking === undefined ? devLogin : asking !== '' && asking === login;
    if (allowed) next(req, res);
    else res.writeHead(403, { 'content-type': 'text/plain; charset=UTF-8' }).end(REFUSED);
  };
}

/**
 * Lets a write through only when its Origin is this server's own address. The login is
 * automatic, so without this another site's page could write as the player.
 */
export const requireOwnOrigin: MiddlewareHandler = async (c, next) => {
  const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
  if (!isRead && !isOwnOrigin(c.req.header('origin'), c.req.header('host'))) {
    return c.text('Refused: this change did not come from the app itself.', 403);
  }
  await next();
};

/** The answer to anyone but the player, for a test to give. */
export function refuseAccess(c: Context): Response {
  return c.text(REFUSED, 403);
}

function isOwnOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined || host === undefined || !URL.canParse(origin)) return false;
  return new URL(origin).host === host.toLowerCase();
}
