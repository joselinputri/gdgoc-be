import crypto from 'crypto';
import { env } from '../config/env';

// ============================================================================
// Commercial-Grade Password Hashing (scrypt) & Stateless HS256 JWT Tokens
// Zero extra dependencies — works identically on Vercel Serverless & Node 22!
// ============================================================================

const JWT_EXPIRES_SECONDS = 7 * 24 * 60 * 60; // 7 days

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(plain: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(plain, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

// Precomputed demo password hash for 'lahirlagi123' (deterministic salt for reproducible seed)
export const DEMO_PASSWORD_PLAIN = 'lahirlagi123';
export const DEMO_PASSWORD_HASH = (() => {
  const salt = 'lahirlagi2026demosalt000000000000';
  const derived = crypto.scryptSync(DEMO_PASSWORD_PLAIN, salt, 64).toString('hex');
  return `${salt}:${derived}`;
})();

export interface AuthTokenPayload {
  sub: string;
  nama: string;
  email?: string;
  peran: string[];
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, 'base64url').toString('utf8');
}

export function signAuthToken(payload: { sub: string; nama: string; email?: string; peran: string[] }): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...payload,
    iat: now,
    exp: now + JWT_EXPIRES_SECONDS,
  };
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const sig = crypto
    .createHmac('sha256', env.jwtSecret)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyAuthToken(token: string): AuthTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', env.jwtSecret)
      .update(`${header}.${body}`)
      .digest('base64url');

    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const decoded = JSON.parse(base64UrlDecode(body)) as AuthTokenPayload;
    const now = Math.floor(Date.now() / 1000);
    if (!decoded.exp || decoded.exp < now) return null;
    return decoded;
  } catch {
    return null;
  }
}
