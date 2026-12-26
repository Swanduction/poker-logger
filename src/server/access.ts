// The two checks every request passes before anything else sees it, each refusing with
// 403: who is asking, and, for a write, whether this app's own page sent it.
//
// Who is asking comes from the header Tailscale Serve sets. That is safe to trust only
// because the server listens on 127.0.0.1 alone
// (docs/adr/0002-hosted-on-the-players-pc-through-tailscale.md).
import type { Context, MiddlewareHandler } from 'hono';

/** The header Tailscale Serve puts the signed-in account in, replacing any a client sent. */
const LOGIN_HEADER = 'tailscale-user-login';

export interface Access {
  /** The one account let in, exactly as Tailscale names it. */
  login?: string;
  /**
   * Development only: also lets in a request with no login header, as from a browser on
   * this PC. main.ts allows it only with the fake sheet.
   */
  devLogin?: boolean;
}

/** Lets through only the allowed account. */
export function requireLogin({ login, devLogin = false }: Access): MiddlewareHandler {
  return async (c, next) => {
    const asking = c.req.header(LOGIN_HEADER);
    const allowed = asking === undefined ? devLogin : asking !== '' && asking === login;
    if (!allowed) return refuseAccess(c);
    await next();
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

/** The answer to anyone but the player. */
export function refuseAccess(c: Context): Response {
  return c.text('Access refused: this app is open only to its owner’s Tailscale account.', 403);
}

function isOwnOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (origin === undefined || host === undefined || !URL.canParse(origin)) return false;
  return new URL(origin).host === host.toLowerCase();
}
