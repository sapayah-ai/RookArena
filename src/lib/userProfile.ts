import type { User as FirebaseUser } from 'firebase/auth';
import {
  Timestamp,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from './firebase.ts';

// Blueprint constraints synced verbatim with firebase-blueprint.json & firestore.rules
export const DISPLAY_NAME_MIN_LENGTH = 2;
export const DISPLAY_NAME_MAX_LENGTH = 60;
export const EMAIL_MAX_LENGTH = 160;
export const PHOTO_URL_MAX_LENGTH = 500;
export const UID_PATTERN = /^[a-zA-Z0-9_-]+$/;

export interface FirestoreUserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  createdAt: string;
  lastLoginAt: string;
}

let interactiveSignInActive = false;

export function setInteractiveSignInActive(active: boolean): void {
  interactiveSignInActive = active;
}

export function isInteractiveSignInActive(): boolean {
  return interactiveSignInActive;
}

function sanitizePhotoUrl(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) return '';
  return trimmed.slice(0, PHOTO_URL_MAX_LENGTH);
}

function deriveInitialDisplayName(firebaseUser: FirebaseUser): string {
  const fromGoogle = (firebaseUser.displayName || '').trim();
  if (fromGoogle.length >= DISPLAY_NAME_MIN_LENGTH) {
    return fromGoogle.slice(0, DISPLAY_NAME_MAX_LENGTH);
  }
  const emailPrefix = (firebaseUser.email || '').split('@')[0]?.trim() || 'Arena User';
  const padded = emailPrefix.length >= DISPLAY_NAME_MIN_LENGTH ? emailPrefix : `${emailPrefix} Player`;
  return padded.slice(0, DISPLAY_NAME_MAX_LENGTH);
}

function timestampToIso(value: unknown, fallback: string): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  return fallback;
}

export function validateDisplayName(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < DISPLAY_NAME_MIN_LENGTH) {
    throw new Error(`Display name must be at least ${DISPLAY_NAME_MIN_LENGTH} characters.`);
  }
  if (trimmed.length > DISPLAY_NAME_MAX_LENGTH) {
    throw new Error(`Display name must be at most ${DISPLAY_NAME_MAX_LENGTH} characters.`);
  }
  return trimmed;
}

/**
 * Loads or creates `users/{uid}` in Firestore on Google Sign-In.
 * - First login: seeds displayName & photoURL from Google account.
 * - Subsequent logins: updates ONLY lastLoginAt (and photoURL if changed),
 *   so any custom RookArena displayName set on Account is preserved permanently.
 */
export async function ensureUserProfile(
  firebaseUser: FirebaseUser,
  options?: { updateLastLogin?: boolean },
): Promise<FirestoreUserProfile> {
  const uid = firebaseUser.uid;
  if (!uid || !UID_PATTERN.test(uid)) {
    throw new Error('Invalid Firebase UID format.');
  }
  const email = (firebaseUser.email || '').trim().slice(0, EMAIL_MAX_LENGTH);
  if (!email) {
    throw new Error('Google account email is unavailable.');
  }

  const profilePath = `users/${uid}`;
  const ref = doc(db, 'users', uid);

  let snap;
  try {
    snap = await getDoc(ref);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, profilePath);
  }

  const nowIso = new Date().toISOString();
  const googlePhoto = sanitizePhotoUrl(firebaseUser.photoURL);

  if (!snap.exists()) {
    const initialName = deriveInitialDisplayName(firebaseUser);
    try {
      await setDoc(ref, {
        uid,
        displayName: initialName,
        email,
        photoURL: googlePhoto,
        createdAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, profilePath);
    }

    return {
      uid,
      displayName: initialName,
      email,
      photoURL: googlePhoto,
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
  }

  const data = snap.data() as Record<string, unknown>;
  const existingName =
    typeof data.displayName === 'string' && data.displayName.trim().length >= DISPLAY_NAME_MIN_LENGTH
      ? data.displayName.trim().slice(0, DISPLAY_NAME_MAX_LENGTH)
      : deriveInitialDisplayName(firebaseUser);
  const existingPhoto = sanitizePhotoUrl(typeof data.photoURL === 'string' ? data.photoURL : '');
  const createdAt = timestampToIso(data.createdAt, nowIso);
  let lastLoginAt = timestampToIso(data.lastLoginAt, nowIso);

  if (options?.updateLastLogin) {
    const updatePayload: Record<string, unknown> = {
      lastLoginAt: serverTimestamp(),
    };
    if (googlePhoto !== existingPhoto) {
      updatePayload.photoURL = googlePhoto;
    }
    try {
      await updateDoc(ref, updatePayload);
      lastLoginAt = nowIso;
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, profilePath);
    }
  }

  return {
    uid,
    displayName: existingName,
    email: typeof data.email === 'string' && data.email ? data.email : email,
    photoURL: options?.updateLastLogin ? googlePhoto : existingPhoto,
    createdAt,
    lastLoginAt,
  };
}

/**
 * Updates ONLY `users/{uid}.displayName` in Firestore.
 * Intentionally does NOT call Firebase Auth updateProfile(), so the user's Google account name is untouched.
 */
export async function saveUserDisplayName(uid: string, nextDisplayName: string): Promise<string> {
  const cleanName = validateDisplayName(nextDisplayName);
  const profilePath = `users/${uid}`;
  const ref = doc(db, 'users', uid);
  try {
    await updateDoc(ref, {
      displayName: cleanName,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, profilePath);
  }
  return cleanName;
}

export async function deleteUserProfileDoc(uid: string): Promise<void> {
  const profilePath = `users/${uid}`;
  try {
    await deleteDoc(doc(db, 'users', uid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, profilePath);
  }
}
