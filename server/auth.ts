import type { NextFunction, Request, Response } from 'express';
import type { UserDTO } from '../shared/types.ts';
import { generateOpaqueToken, hashToken } from './crypto.ts';
import { createSession, deleteSession, getDb, getSessionUser, toUserDTO } from './db.ts';

export const SESSION_COOKIE_NAME = 'rookarena_session';
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export interface AuthenticatedRequest extends Request {
  user?: UserDTO;
  sessionTokenHash?: string;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get('x-forwarded-proto');
  if (proto && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string): void {
  const secure = isSecureRequest(req);
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    partitioned: secure,
    maxAge: SESSION_TTL_MS,
    path: '/',
  });
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    partitioned: secure,
    path: '/',
  });
}

export function issueSession(req: Request, res: Response, userId: string): string {
  const db = getDb();
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  createSession(db, tokenHash, userId, SESSION_TTL_MS);
  setSessionCookie(req, res, rawToken);
  return rawToken;
}

export function extractSessionToken(req: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = req.get('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, viaCookie: false };
  }
  const cookieToken = (req.cookies as Record<string, string | undefined> | undefined)?.[
    SESSION_COOKIE_NAME
  ];
  if (cookieToken && typeof cookieToken === 'string') {
    return { token: cookieToken, viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

export function resolveSessionFromHeaders(
  authHeader: string | undefined,
  cookieHeader: string | undefined,
): UserDTO | null {
  let token: string | null = null;
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim() || null;
  }
  if (!token && cookieHeader) {
    const pairs = cookieHeader.split(';');
    for (const pair of pairs) {
      const idx = pair.indexOf('=');
      if (idx === -1) continue;
      const k = pair.slice(0, idx).trim();
      if (k === SESSION_COOKIE_NAME) {
        token = decodeURIComponent(pair.slice(idx + 1).trim());
        break;
      }
    }
  }
  if (!token) return null;
  const userRow = getSessionUser(getDb(), hashToken(token));
  return userRow ? toUserDTO(userRow) : null;
}

function isSameOrigin(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin) {
    // Allow non-browser or custom-header requests without Origin
    return Boolean(req.get('x-requested-with')) || !req.get('sec-fetch-site') || req.get('sec-fetch-site') === 'same-origin';
  }
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return false;
  try {
    const originHost = new URL(origin).host;
    return originHost === host;
  } catch {
    return false;
  }
}

export function attachOptionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): void {
  const { token } = extractSessionToken(req);
  if (token) {
    const tokenHash = hashToken(token);
    const userRow = getSessionUser(getDb(), tokenHash);
    if (userRow) {
      req.user = toUserDTO(userRow);
      req.sessionTokenHash = tokenHash;
    }
  }
  next();
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): void {
  const { token, viaCookie } = extractSessionToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  // Protect cookie-authenticated state-changing requests against CSRF
  if (viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (!isSameOrigin(req) && !req.get('x-requested-with')) {
      res.status(403).json({ error: 'Cross-origin request blocked.' });
      return;
    }
  }
  const tokenHash = hashToken(token);
  const userRow = getSessionUser(getDb(), tokenHash);
  if (!userRow) {
    res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
    return;
  }
  req.user = toUserDTO(userRow);
  req.sessionTokenHash = tokenHash;
  next();
}

export function revokeCurrentSession(req: AuthenticatedRequest, res: Response): void {
  if (req.sessionTokenHash) {
    deleteSession(getDb(), req.sessionTokenHash);
  } else {
    const { token } = extractSessionToken(req);
    if (token) {
      deleteSession(getDb(), hashToken(token));
    }
  }
  clearSessionCookie(req, res);
}

// Lightweight per-IP sliding window rate limiter for auth endpoints
const authAttempts = new Map<string, number[]>();

export function rateLimitAuth(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 60_000;
  const maxRequests = 25;
  const list = (authAttempts.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    res.status(429).json({ error: 'Too many authentication attempts. Please wait a minute.' });
    return;
  }
  list.push(now);
  authAttempts.set(ip, list);
  next();
}
