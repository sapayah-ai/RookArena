import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import fs from 'node:fs';
import path from 'node:path';

interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export interface VerifiedGoogleUser {
  uid: string;
  email: string;
  name: string | null;
  picture: string | null;
  emailVerified: boolean;
  signInProvider: string;
}

let cachedApp: App | null = null;

function readFirebaseProjectId(): string {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    const configProjectId = parsed.projectId?.trim();
    if (configProjectId && configProjectId !== 'remixed-project-id') {
      return configProjectId;
    }
  }

  const envProjectId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (envProjectId) {
    return envProjectId;
  }

  throw new Error('Firebase projectId is not configured in firebase-applet-config.json.');
}

export function getFirebaseAdminApp(): App {
  if (cachedApp) {
    return cachedApp;
  }
  if (getApps().length > 0) {
    cachedApp = getApp();
    return cachedApp;
  }
  const projectId = readFirebaseProjectId();
  // Initializing with projectId only works without IAM for verifyIdToken(token).
  cachedApp = initializeApp({ projectId });
  return cachedApp;
}

export class FirebaseAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

export async function verifyFirebaseGoogleIdToken(token: string): Promise<VerifiedGoogleUser> {
  if (!token || typeof token !== 'string' || token.length < 20) {
    throw new FirebaseAuthError('Invalid authentication token.', 401);
  }

  let decoded: DecodedIdToken;
  try {
    const auth = getAuth(getFirebaseAdminApp());
    // Uses public Google certs (no IAM needed, works on any Firebase project).
    decoded = await auth.verifyIdToken(token);
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/id-token-expired') {
      throw new FirebaseAuthError('Your Google session expired. Please sign in again.', 401);
    }
    throw new FirebaseAuthError('Invalid or unverifiable Firebase ID token.', 401);
  }

  const signInProvider = decoded.firebase?.sign_in_provider || '';
  if (signInProvider !== 'google.com') {
    throw new FirebaseAuthError('Only Google Sign-In accounts are permitted.', 403);
  }

  const email = (decoded.email || '').toLowerCase().trim();
  if (!email) {
    throw new FirebaseAuthError('Google account email is missing from the ID token.', 401);
  }

  if (decoded.email_verified !== true) {
    throw new FirebaseAuthError('Google account email must be verified.', 403);
  }

  const picture =
    typeof decoded.picture === 'string' && decoded.picture.startsWith('https://')
      ? decoded.picture.slice(0, 500)
      : null;
  const name =
    typeof decoded.name === 'string' && decoded.name.trim()
      ? decoded.name.trim().slice(0, 60)
      : null;

  return {
    uid: decoded.uid,
    email,
    name,
    picture,
    emailVerified: true,
    signInProvider,
  };
}

let secureTokenFetchOverride: typeof fetch | null = null;

/** Allows automated tests to mock Google Secure Token Service exchanges cleanly. */
export function setSecureTokenFetchForTests(customFetch: typeof fetch | null): void {
  secureTokenFetchOverride = customFetch;
}

function readFirebaseWebApiKey(): string {
  const envKey = process.env.FIREBASE_API_KEY?.trim();
  if (envKey) return envKey;

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('Missing firebase-applet-config.json.');
  }
  const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { apiKey?: string };
  const apiKey = parsed.apiKey?.trim();
  if (!apiKey) {
    throw new Error('Firebase apiKey is missing from firebase-applet-config.json.');
  }
  return apiKey;
}

export interface RefreshedFirebaseSession {
  idToken: string;
  refreshToken: string;
  expiresAtMs: number;
  uid: string;
}

/**
 * Exchanges a Firebase refresh token held strictly in memory on the running match
 * for a fresh ID token via Google's official Secure Token Service REST API.
 * Works on Google-hosted (Starter Tier) projects with zero IAM or service account keys.
 */
export async function exchangeFirebaseRefreshToken(
  refreshToken: string,
  expectedUid: string,
): Promise<RefreshedFirebaseSession> {
  if (!refreshToken || refreshToken.length < 20) {
    throw new FirebaseAuthError('Refresh token is missing or invalid.', 401);
  }
  const apiKey = readFirebaseWebApiKey();
  const url = `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`;
  const transport = secureTokenFetchOverride ?? globalThis.fetch;

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });

  const res = await transport(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    id_token?: string;
    refresh_token?: string;
    expires_in?: string;
    user_id?: string;
    error?: { message?: string };
  };

  if (!res.ok || !payload.id_token || !payload.user_id) {
    const code = payload.error?.message || `HTTP_${res.status}`;
    throw new FirebaseAuthError(
      `Unable to refresh match authentication session (${code}).`,
      401,
    );
  }

  if (payload.user_id !== expectedUid) {
    throw new FirebaseAuthError('Refreshed token UID does not match match owner.', 403);
  }

  const expiresInSec = Math.max(60, Number(payload.expires_in) || 3600);
  return {
    idToken: payload.id_token,
    refreshToken: payload.refresh_token || refreshToken,
    expiresAtMs: Date.now() + expiresInSec * 1000,
    uid: payload.user_id,
  };
}
