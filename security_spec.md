# RookArena Firestore Security Specification

## 1. Data Invariants

1. **Identity Binding**: A document at `/users/{uid}` may only be created, read, updated, or deleted by the authenticated Google user whose `request.auth.uid == uid` with `request.auth.token.email_verified == true`.
2. **No Password Storage**: Profile documents strictly allow only `['uid', 'displayName', 'email', 'photoURL', 'createdAt', 'lastLoginAt']`. Password or credential fields are rejected.
3. **Immutable Fields**: `uid`, `email`, and `createdAt` cannot be modified after creation.
4. **PII Isolation**: Because `/users/{uid}` contains `email`, both `get` and `write` are owner-only, and `list` is completely denied (`allow list: if false;`).
5. **Temporal Integrity**: `createdAt` on create and `lastLoginAt` on create/login update must equal `request.time` (Firestore server timestamp).
6. **Length & Type Bounds**:
   - `uid`: string, length 1–128, matches `^[a-zA-Z0-9_\-]+$`
   - `displayName`: string, length 2–60
   - `email`: string, length 3–160, matches `request.auth.token.email`
   - `photoURL`: optional string, length 0–500 (empty string or `https://` URL)
   - `createdAt`, `lastLoginAt`: Firestore `timestamp`

## 2. Adversarial "Dirty Dozen" Payloads

All 12 payloads below must be rejected (`PERMISSION_DENIED`):

1. **Cross-user read**: Authenticated user `alice` calls `get('/users/bob')`.
2. **Collection list scraping**: Authenticated user calls `list('/users')`.
3. **Spoofed UID on create**: `alice` creates `/users/alice` with `{ uid: 'bob', ... }`.
4. **Unverified email write**: User with `email_verified: false` creates `/users/{uid}`.
5. **Spoofed email on create**: `alice@gmail.com` creates `/users/alice` with `email: 'admin@gmail.com'`.
6. **Shadow/ghost field injection**: Create or update with extra key `{ role: 'admin' }` or `{ passwordHash: 'abc' }`.
7. **Immutable field tampering**: Owner updates `/users/{uid}` changing `email`, `uid`, or `createdAt`.
8. **Oversized displayName**: Update `displayName` to a 61+ character string (or 1-character string).
9. **Unsafe photoURL**: Set `photoURL` to `javascript:alert(1)` or a 501+ character string.
10. **Client-forged timestamp**: Create with client-supplied `createdAt` != `request.time`.
11. **Malformed document ID**: Access `/users/invalid$id!with*bad#chars` (fails `isValidId`).
12. **Unauthenticated access**: Signed-out caller attempts any read or write on `/users/{uid}`.
