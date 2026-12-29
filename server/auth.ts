import type { NextFunction, Request, Response } from 'express';
import type { UserDTO } from '../shared/types.ts';
import {
  FirebaseAuthError,
  verifyFirebaseGoogleIdToken,
  type VerifiedGoogleUser,
} from './firebaseAdmin.ts';
import {
  FirestoreRepoError,
  ensureUserProfileDoc,
  getUserProfile,
  toUserDTO,
} from './firestoreRepo.ts';

export const SESSION_COOKIE_NAME = 'rookarena_session';
// Firebase ID tokens expire after ~1 hour; mirror with a short-lived HttpOnly cookie for WebSocket auth.
export const SESSION_COOKIE_MAX_AGE_MS = 1000 * 60 * 55;

export interface AuthenticatedRequest extends Request {
  user?: UserDTO;
  firebaseUser?: VerifiedGoogleUser;
  idToken?: string;
}

export interface ResolvedSession {
  user: UserDTO;
  idToken: string;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.get('x-forwarded-proto');
  if (proto && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

export function setIdTokenCookie(req: Request, res: Response, idToken: string): void {
  const secure = isSecureRequest(req);
  res.cookie(SESSION_COOKIE_NAME, idToken, {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    partitioned: secure,
    maxAge: SESSION_COOKIE_MAX_AGE_MS,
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

export function extractBearerOrCookieToken(req: Request): { token: string | null; viaCookie: boolean } {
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

function fallbackUserFromClaims(decoded: VerifiedGoogleUser): UserDTO {
  const fallbackName = decoded.email.split('@')[0]?.slice(0, 60) || 'Arena User';
  const nowIso = new Date().toISOString();
  return {
    id: decoded.uid,
    uid: decoded.uid,
    email: decoded.email,
    displayName: decoded.name || (fallbackName.length >= 2 ? fallbackName : `${fallbackName} Player`),
    photoURL: decoded.picture ?? null,
    createdAt: nowIso,
    lastLoginAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function resolveSessionFromHeaders(
  authHeader: string | undefined,
  cookieHeader: string | undefined,
): Promise<ResolvedSession | null> {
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
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await getUserProfile(decoded.uid, token);
    return {
      user: doc ? toUserDTO(doc) : fallbackUserFromClaims(decoded),
      idToken: token,
    };
  } catch {
    return null;
  }
}

function isSameOrigin(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin) {
    return (
      Boolean(req.get('x-requested-with')) ||
      !req.get('sec-fetch-site') ||
      req.get('sec-fetch-site') === 'same-origin'
    );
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

export async function attachOptionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const { token } = extractBearerOrCookieToken(req);
  if (!token) {
    next();
    return;
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: decoded.name || undefined,
        photoURL: decoded.picture,
      },
      token,
    );
    req.firebaseUser = decoded;
    req.user = toUserDTO(doc);
    req.idToken = token;
  } catch {
    // Optional auth: treat invalid/expired token as unauthenticated spectator
  }
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const { token, viaCookie } = extractBearerOrCookieToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please continue with Google.' });
    return;
  }
  if (viaCookie && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (!isSameOrigin(req) && !req.get('x-requested-with')) {
      res.status(403).json({ error: 'Cross-origin request blocked.' });
      return;
    }
  }
  try {
    const decoded = await verifyFirebaseGoogleIdToken(token);
    const doc = await ensureUserProfileDoc(
      {
        uid: decoded.uid,
        email: decoded.email,
        displayName: decoded.name || undefined,
        photoURL: decoded.picture,
      },
      token,
    );
    req.firebaseUser = decoded;
    req.user = toUserDTO(doc);
    req.idToken = token;
    next();
  } catch (err) {
    if (err instanceof FirebaseAuthError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof FirestoreRepoError) {
      const status = err.httpStatus === 401 ? 401 : err.httpStatus === 403 ? 403 : 502;
      res.status(status).json({ error: err.message });
      return;
    }
    res.status(401).json({ error: 'Authentication verification failed. Please sign in with Google again.' });
  }
}

export function revokeCurrentSession(req: Request, res: Response): void {
  clearSessionCookie(req, res);
}

// Lightweight per-IP sliding window rate limiter for auth session sync endpoint
const authAttempts = new Map<string, number[]>();

export function rateLimitAuth(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 60_000;
  const maxRequests = 40;
  const list = (authAttempts.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= maxRequests) {
    res.status(429).json({ error: 'Too many authentication attempts. Please wait a minute.' });
    return;
  }
  list.push(now);
  authAttempts.set(ip, list);
  next();
}
