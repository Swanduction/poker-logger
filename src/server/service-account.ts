// The sign-in as a service account, a TokenSource: it trades the claim it signs with the key
// file for an access token, and keeps that until shortly before it runs out.
//
// Its messages are for the player. They never hold the key or the account's address.
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { TokenSource } from '../sheet/google-api.ts';
import { parse, readRequest, refusal, twice } from '../sheet/google-request.ts';
import { SheetError } from '../sheet/index.ts';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
/** A sign-in is renewed this long before it runs out, so that it outlasts an operation. */
const RENEW_EARLY = 5 * 60_000;

export interface ServiceAccountOptions {
  /** The service account's JSON key file. */
  keyFile: string;
  /** Sends the requests. Default: the global fetch. */
  fetch?: typeof fetch;
}

export function createServiceAccount({ keyFile, fetch: send = fetch }: ServiceAccountOptions): TokenSource {
  let signedIn: { token: string; renewAt: number } | null = null;

  return {
    async token(signal) {
      if (signedIn && Date.now() < signedIn.renewAt) return signedIn.token;
      const assertion = signedClaim(await readKey(keyFile));
      const { status, body } = await twice(() =>
        readRequest(
          send,
          TOKEN_URL,
          {
            method: 'POST',
            body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
          },
          signal,
        ),
      );
      const { access_token: token, expires_in: seconds } = (body ?? {}) as { access_token?: unknown; expires_in?: unknown };
      if (status === 429) throw new SheetError('did-not-happen', refusal(status));
      if (status !== 200 || typeof token !== 'string') {
        throw new SheetError(
          'did-not-happen',
          "Google refused the sign-in. Check that the key in POKER_LOGGER_GOOGLE_KEY_FILE hasn't been deleted in Google Cloud, and that this PC's clock is right.",
        );
      }
      signedIn = { token, renewAt: Date.now() + (typeof seconds === 'number' ? seconds * 1000 : 0) - RENEW_EARLY };
      return token;
    },
    refused(token) {
      if (signedIn?.token === token) signedIn = null;
    },
  };
}

interface Key {
  client_email: string;
  private_key: string;
}

async function readKey(file: string): Promise<Key> {
  const text = await readFile(file, 'utf8').catch(() => {
    throw new SheetError(
      'did-not-happen',
      "The Google key file can't be read. Check that POKER_LOGGER_GOOGLE_KEY_FILE names it and that you may read it.",
    );
  });
  const key = parse(text) as Partial<Key> | null;
  if (typeof key?.client_email !== 'string' || typeof key.private_key !== 'string') throw notAKey();
  return key as Key;
}

const notAKey = () =>
  new SheetError(
    'did-not-happen',
    "The file POKER_LOGGER_GOOGLE_KEY_FILE names isn't a service account's JSON key. Download a new key from Google Cloud.",
  );

/** The signed claim a service account trades for a token (Google's OAuth 2.0 for service accounts). */
function signedClaim(key: Key): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
  const claim = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: key.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })}`;
  try {
    return `${claim}.${createSign('RSA-SHA256').update(claim).sign(key.private_key, 'base64url')}`;
  } catch {
    throw notAKey();
  }
}
