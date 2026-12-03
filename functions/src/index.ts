/* Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0. */
import { createHash, randomBytes } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { defineString } from 'firebase-functions/params';
import { onRequest } from 'firebase-functions/v2/https';
import type { Response } from 'express';

initializeApp();
const database = getFirestore();
const accountOrigin = defineString('AGNI_ACCOUNT_ORIGIN');
const codeLifetimeMs = 2 * 60_000;
const codePattern = /^[A-Za-z0-9_-]{43}$/;

function fail(response: Response, status: number, message: string): void {
	response.status(status).json({ error: message });
}

function validRedirectUri(value: string): boolean {
	try {
		const uri = new URL(value);
		return uri.protocol === 'http:' && uri.hostname === '127.0.0.1' && Number(uri.port) >= 1024 && Number(uri.port) <= 65535 && uri.pathname === '/oauth/callback' && !uri.username && !uri.password && !uri.search && !uri.hash;
	} catch { return false; }
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }

export const agniOAuth = onRequest({ region: 'asia-south1', maxInstances: 5, timeoutSeconds: 30 }, async (request, response) => {
	const webOrigin = accountOrigin.value();
	response.set('Cache-Control', 'no-store');
	if (request.method === 'OPTIONS') {
		if (request.headers.origin !== webOrigin) { response.status(403).end(); return; }
		response.set('Access-Control-Allow-Origin', webOrigin).set('Access-Control-Allow-Methods', 'POST, OPTIONS').set('Access-Control-Allow-Headers', 'content-type').set('Access-Control-Max-Age', '600').status(204).end();
		return;
	}
	const route = request.path.endsWith('/oauth/authorize') ? 'authorize' : request.path.endsWith('/oauth/token') ? 'token' : request.path.endsWith('/oauth/revoke') ? 'revoke' : request.path.endsWith('/oauth/usage') ? 'usage' : '';
	if (route === 'usage' && request.method === 'POST') {
		const input = request.body as Record<string, unknown>;
		if (request.headers.origin && request.headers.origin !== webOrigin) { fail(response, 403, 'This Agni app is not authorized.'); return; }
		if (input.action === 'read') {
			const idToken = input.idToken;
			if (typeof idToken !== 'string' || !idToken || idToken.length > 16_384) { fail(response, 400, 'Invalid account request.'); return; }
			try {
				const decoded = await getAuth().verifyIdToken(idToken, true);
				const snapshot = await database.collection('agniUsage').doc(decoded.uid).get();
				const data = snapshot.data();
				response.set('Access-Control-Allow-Origin', webOrigin).set('Vary', 'Origin').json({ approximateTokens: Number(data?.approximateTokens) || 0, lastEditorUse: data?.lastEditorUse?.toMillis?.() || null });
			} catch { fail(response, 401, 'Please sign in again to view usage.'); }
			return;
		}
		const sessionToken = input.sessionToken;
		const approximateTokens = input.approximateTokens;
		if (typeof sessionToken !== 'string' || !codePattern.test(sessionToken) || typeof approximateTokens !== 'number' || !Number.isSafeInteger(approximateTokens) || approximateTokens < 0 || approximateTokens > 100_000_000) { fail(response, 400, 'Invalid usage update.'); return; }
		const sessionRef = database.collection('agniDesktopSessions').doc(digest(sessionToken));
		const session = await sessionRef.get();
		const account = session.data();
		if (!account || account.expiresAt?.toMillis?.() <= Date.now()) { fail(response, 401, 'Agni session expired. Please sign in again.'); return; }
		await database.collection('agniUsage').doc(String(account.uid)).set({ approximateTokens: FieldValue.increment(approximateTokens), lastEditorUse: FieldValue.serverTimestamp() }, { merge: true });
		response.status(204).end();
		return;
	}
	if (request.method !== 'POST' || !route) { fail(response, 404, 'Not found.'); return; }
	if (route === 'authorize') {
		if (request.headers.origin !== webOrigin) { fail(response, 403, 'This Agni app is not authorized.'); return; }
		const { idToken, redirectUri, state, codeChallenge, codeChallengeMethod } = request.body as Record<string, unknown>;
		const invalidFields = [
			typeof idToken !== 'string' || !idToken || idToken.length > 16_384 ? 'sign-in token' : '',
			typeof redirectUri !== 'string' || !validRedirectUri(redirectUri) ? 'desktop callback address' : '',
			typeof state !== 'string' || !codePattern.test(state) ? 'state' : '',
			typeof codeChallenge !== 'string' || !codePattern.test(codeChallenge) ? 'PKCE challenge' : '',
			codeChallengeMethod !== 'S256' ? 'PKCE method' : ''
		].filter(Boolean);
		if (invalidFields.length) { fail(response, 400, `Invalid authorization request (${invalidFields.join(', ')}).`); return; }
		const validIdToken = idToken as string;
		const callbackUri = redirectUri as string;
		const validState = state as string;
		const validCodeChallenge = codeChallenge as string;
		try {
			const decoded = await getAuth().verifyIdToken(validIdToken, true);
			for (const collection of ['agniAuthorizationCodes', 'agniDesktopSessions']) {
				const expired = await database.collection(collection).where('expiresAt', '<=', Timestamp.now()).limit(300).get();
				if (!expired.empty) {
					const batch = database.batch();
					for (const document of expired.docs) { batch.delete(document.ref); }
					await batch.commit();
				}
			}
			const code = randomBytes(32).toString('base64url');
			const expiresAt = Date.now() + codeLifetimeMs;
			const ref = database.collection('agniAuthorizationCodes').doc(digest(code));
			await ref.create({ uid: decoded.uid, email: decoded.email || '', displayName: typeof decoded.name === 'string' ? decoded.name : '', redirectUri: callbackUri, state: validState, codeChallenge: validCodeChallenge, expiresAt: Timestamp.fromMillis(expiresAt), createdAt: FieldValue.serverTimestamp() });
			response.set('Access-Control-Allow-Origin', webOrigin).set('Vary', 'Origin').json({ callbackUrl: `${callbackUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(validState)}` });
		} catch (error) {
			console.error('Agni authorization failed:', error);
			fail(response, 401, 'Agni could not verify your sign-in. Please sign in again.');
		}
		return;
	}
	if (route === 'revoke') {
		const { sessionToken } = request.body as Record<string, unknown>;
		if (typeof sessionToken !== 'string' || !codePattern.test(sessionToken)) { fail(response, 400, 'Invalid session request.'); return; }
		await database.collection('agniDesktopSessions').doc(digest(sessionToken)).delete();
		response.status(204).end();
		return;
	}
	const { code, verifier, redirectUri } = request.body as Record<string, unknown>;
	if (typeof code !== 'string' || !codePattern.test(code) || typeof verifier !== 'string' || !codePattern.test(verifier) || typeof redirectUri !== 'string' || !validRedirectUri(redirectUri)) { fail(response, 400, 'Invalid token request.'); return; }
	const ref = database.collection('agniAuthorizationCodes').doc(digest(code));
	try {
		const account = await database.runTransaction(async transaction => {
			const snapshot = await transaction.get(ref);
			if (!snapshot.exists) { throw new Error('invalid_code'); }
			const record = snapshot.data();
			if (!record || record.redirectUri !== redirectUri || record.expiresAt.toMillis() < Date.now() || record.codeChallenge !== createHash('sha256').update(verifier).digest('base64url')) { throw new Error('invalid_code'); }
			transaction.delete(ref);
			return { uid: String(record.uid), email: String(record.email || ''), displayName: String(record.displayName || '') };
		});
		const sessionToken = randomBytes(32).toString('base64url');
		const sessionExpiresAt = Date.now() + 7 * 24 * 60 * 60_000;
		await database.collection('agniDesktopSessions').doc(digest(sessionToken)).create({ ...account, expiresAt: Timestamp.fromMillis(sessionExpiresAt), createdAt: FieldValue.serverTimestamp() });
		response.json({ sessionToken, account, expiresAt: sessionExpiresAt });
	} catch (error) {
		console.warn('Agni authorization exchange failed:', error instanceof Error ? error.message : 'unknown error');
		fail(response, 400, 'The authorization code is invalid, expired, or already used. Please sign in again.');
	}
});
