import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  decryptSecret,
  encryptSecret,
  isEncryptionKeyConfigured,
  resetEncryptionKeyCacheForTests,
} from '../server/crypto.ts';
import {
  FirebaseAuthError,
  exchangeFirebaseRefreshToken,
  setSecureTokenFetchForTests,
} from '../server/firebaseAdmin.ts';
import {
  createConnectionDoc,
  createMatchDoc,
  findMatchById,
  getFirestoreConfig,
  listMatchMoves,
  setFirestoreFetchForTests,
  toMatchDTO,
  type FsValue,
} from '../server/firestoreRepo.ts';
import {
  clearOwnerRefreshTokens,
  enrichMatchDTO,
  hasActiveRunner,
  startOrResumeMatch,
  waitForMatchRunner,
} from '../server/matchEngine.ts';
import { INITIAL_FEN } from '../shared/types.ts';

function makeJwtWithExp(expEpochSec: number, uid: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: uid, user_id: uid, exp: expEpochSec })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createSimpleMockFirestore(uidResolver: (bearer: string) => string | null) {
  const store = new Map<string, { name: string; fields: Record<string, FsValue>; updateTime: string }>();
  let tick = 1;
  const nextTs = () => new Date(Date.parse('2026-12-28T10:00:00.000Z') + tick++ * 1000).toISOString();

  const rel = (u: string) => {
    const marker = '/documents/';
    const i = u.indexOf(marker);
    if (i === -1) return u;
    return u.slice(i + marker.length).split('?')[0].split(':')[0];
  };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const auth = new Headers(init?.headers).get('authorization') || '';
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    const uid = bearer ? uidResolver(bearer) : null;
    if (!uid) {
      return json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'Expired token.' } }, 401);
    }

    if (urlStr.endsWith(':commit') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}')) as {
        writes: Array<{
          update?: { name: string; fields: Record<string, FsValue> };
          updateMask?: { fieldPaths: string[] };
          updateTransforms?: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }>;
          currentDocument?: { exists?: boolean; updateTime?: string };
        }>;
      };
      const ts = nextTs();
      for (const w of body.writes) {
        if (!w.update) continue;
        const p = rel(w.update.name);
        const ex = store.get(p);
        if (w.currentDocument?.exists === false && ex) {
          return json({ error: { code: 409, status: 'ALREADY_EXISTS', message: 'Already exists.' } }, 409);
        }
        if (w.currentDocument?.updateTime && ex && ex.updateTime !== w.currentDocument.updateTime) {
          return json({ error: { code: 409, status: 'FAILED_PRECONDITION', message: 'Stale write.' } }, 409);
        }
      }
      for (const w of body.writes) {
        if (!w.update) continue;
        const p = rel(w.update.name);
        const ex = store.get(p);
        const fields = ex ? { ...ex.fields } : {};
        if (w.updateMask?.fieldPaths) {
          for (const k of w.updateMask.fieldPaths) {
            if (k in w.update.fields) fields[k] = w.update.fields[k];
          }
        } else {
          Object.assign(fields, w.update.fields);
        }
        for (const tr of w.updateTransforms ?? []) {
          if (tr.setToServerValue === 'REQUEST_TIME') fields[tr.fieldPath] = { timestampValue: ts };
        }
        store.set(p, { name: w.update.name, fields, updateTime: ts });
      }
      return json({ commitTime: ts, writeResults: body.writes.map(() => ({ updateTime: ts })) });
    }

    if (method === 'GET') {
      const p = rel(urlStr);
      const parts = p.split('/').filter(Boolean);
      if (parts.length % 2 === 1) {
        const prefix = `${p}/`;
        const docs = [...store.entries()]
          .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .map(([, v]) => v);
        return json({ documents: docs });
      }
      const doc = store.get(p);
      if (!doc) return json({ error: { code: 404, status: 'NOT_FOUND', message: 'Missing.' } }, 404);
      return json(doc);
    }

    return json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Unhandled.' } }, 400);
  }) as typeof fetch;

  return { mockFetch, store };
}

describe('RookArena final stabilization checks', () => {
  it('keeps ENCRYPTION_KEY deterministic across simulated restarts and rejects wrong keys', () => {
    const prevKey = process.env.ENCRYPTION_KEY;
    try {
      process.env.ENCRYPTION_KEY = 'stable-rookarena-master-key-32-chars-minimum!';
      resetEncryptionKeyCacheForTests();
      assert.equal(isEncryptionKeyConfigured(), true);

      const originalApiKey = 'ollama-custom-secret-key-987654321';
      const sealed = encryptSecret(originalApiKey);

      // Simulate server restart with identical ENCRYPTION_KEY
      resetEncryptionKeyCacheForTests();
      assert.equal(decryptSecret(sealed.encryptedKey, sealed.iv, sealed.authTag), originalApiKey);

      // Simulate restart with a different ENCRYPTION_KEY — must fail cleanly
      process.env.ENCRYPTION_KEY = 'completely-different-master-key-32-chars-xyz!';
      resetEncryptionKeyCacheForTests();
      assert.throws(() => decryptSecret(sealed.encryptedKey, sealed.iv, sealed.authTag));
    } finally {
      if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
      else process.env.ENCRYPTION_KEY = prevKey;
      resetEncryptionKeyCacheForTests();
    }
  });

  it('keeps Firebase Auth and Cloud Firestore consistently targeted to the same project', () => {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    const fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
      projectId: string;
      authDomain: string;
      firestoreDatabaseId: string;
      apiKey: string;
    };
    const fsCfg = getFirestoreConfig();
    assert.equal(fsCfg.projectId, fileConfig.projectId);
    assert.equal(fsCfg.databaseId, fileConfig.firestoreDatabaseId);
    assert.equal(fileConfig.projectId, 'spherical-skill-44flp');
    assert.equal(fileConfig.authDomain, 'spherical-skill-44flp.firebaseapp.com');
    assert.ok(fileConfig.apiKey.startsWith('AIza'));
  });

  it('validates UID match when exchanging Firebase refresh tokens', async () => {
    setSecureTokenFetchForTests((async () =>
      new Response(
        JSON.stringify({
          id_token: makeJwtWithExp(Math.floor(Date.now() / 1000) + 3600, 'uid_expected'),
          refresh_token: 'rotated_refresh_token_1234567890',
          expires_in: '3600',
          user_id: 'uid_expected',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch);

    try {
      const ok = await exchangeFirebaseRefreshToken('initial_refresh_token_1234567890', 'uid_expected');
      assert.equal(ok.uid, 'uid_expected');
      assert.equal(ok.refreshToken, 'rotated_refresh_token_1234567890');

      await assert.rejects(
        () => exchangeFirebaseRefreshToken('initial_refresh_token_1234567890', 'uid_other'),
        (err: unknown) => err instanceof FirebaseAuthError && err.status === 403,
      );
    } finally {
      setSecureTokenFetchForTests(null);
    }
  });

  it('runs a match to checkmate even after ID token expiry using in-memory refresh token and prevents duplicate runners', async () => {
    const uid = 'uid_bg_owner';
    const freshToken = makeJwtWithExp(Math.floor(Date.now() / 1000) + 3600, uid);
    const expiringToken = makeJwtWithExp(Math.floor(Date.now() / 1000) + 10, uid); // expires in 10s (<5m buffer)
    const refreshToken = 'bg_refresh_token_abcdefghijklmnopqrstuvwxyz';
    let refreshCalls = 0;

    const { mockFetch } = createSimpleMockFirestore((bearer) => {
      if (bearer === freshToken || bearer === expiringToken) return uid;
      return null;
    });
    const originalFetch = globalThis.fetch;
    setFirestoreFetchForTests(mockFetch);
    setSecureTokenFetchForTests((async (input: string | URL | Request, init?: RequestInit) => {
      assert.ok(String(input).includes('securetoken.googleapis.com/v1/token'));
      assert.ok(String(init?.body || '').includes(`refresh_token=${refreshToken}`));
      refreshCalls += 1;
      return new Response(
        JSON.stringify({
          id_token: freshToken,
          refresh_token: 'rotated_refresh_token_abcdefghijklmnopqrstuvwxyz',
          expires_in: '3600',
          user_id: uid,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch);

    try {
      const sealed = encryptSecret('sk-custom-bg-key-123456789');
      const conn = await createConnectionDoc(
        uid,
        {
          id: 'conn-bg',
          provider: 'custom',
          label: 'BG Custom',
          baseUrl: 'https://93.184.216.34/v1',
          defaultModel: 'bg-model',
          encryptedKey: sealed.encryptedKey,
          iv: sealed.iv,
          authTag: sealed.authTag,
          keyHint: '••••6789',
        },
        freshToken,
      );

      // Start from 1 move before Fool's Mate (Black plays Qh4#)
      const preMateFen = 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2';
      await createMatchDoc(
        {
          id: 'm-bg-mate',
          userId: uid,
          ownerName: 'BG Host',
          title: 'Browser-Independent Mate',
          isPublic: true,
          status: 'waiting',
          whiteConnectionId: conn.id,
          whiteProvider: 'custom',
          whiteModel: 'bg-model',
          whiteLabel: 'BG Custom',
          whiteFallbackConnectionId: null,
          whiteFallbackProvider: null,
          whiteFallbackModel: null,
          whiteFallbackLabel: null,
          blackConnectionId: conn.id,
          blackProvider: 'custom',
          blackModel: 'bg-model',
          blackLabel: 'BG Custom',
          blackFallbackConnectionId: null,
          blackFallbackProvider: null,
          blackFallbackModel: null,
          blackFallbackLabel: null,
          moveDelayMs: 400,
          maxPlies: 60,
          currentFen: preMateFen,
          pgn: '',
          turn: 'b',
          moveCount: 3,
          result: null,
          resultReason: null,
          errorMessage: null,
          errorMeta: null,
          startedAt: null,
          completedAt: null,
        },
        freshToken,
      );

      let aiCalls = 0;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (urlStr.includes('firestore.googleapis.com')) return mockFetch(input, init);
        aiCalls += 1;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"move":"Qh4#","rationale":"Checkmate."}' } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch;

      // Simulate 3 concurrent /start requests hitting at the exact same tick
      await Promise.all([
        startOrResumeMatch('m-bg-mate', expiringToken, refreshToken),
        startOrResumeMatch('m-bg-mate', expiringToken, refreshToken),
        startOrResumeMatch('m-bg-mate', expiringToken, refreshToken),
      ]);

      await waitForMatchRunner('m-bg-mate');

      assert.ok(refreshCalls >= 1, 'Expected automatic Secure Token refresh before commit');
      assert.equal(aiCalls, 1, 'Expected single-runner lock to prevent duplicate AI move calls');
      assert.equal(hasActiveRunner('m-bg-mate'), false);

      const finalDoc = await findMatchById('m-bg-mate', freshToken);
      assert.equal(finalDoc?.doc.status, 'completed');
      assert.equal(finalDoc?.doc.result, '0-1');

      const moves = await listMatchMoves('m-bg-mate', freshToken);
      assert.equal(moves.length, 1);
      assert.equal(moves[0].san, 'Qh4#');

      // Ensure enrichMatchDTO accurately exposes runnerActive=false after completion or restart
      const dto = enrichMatchDTO(toMatchDTO(finalDoc!.doc, uid));
      assert.equal(dto.runnerActive, false);

      clearOwnerRefreshTokens(uid);
    } finally {
      globalThis.fetch = originalFetch;
      setFirestoreFetchForTests(null);
      setSecureTokenFetchForTests(null);
    }
  });
});
