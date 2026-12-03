import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.8.0/firebase-app.js';
import { getAuth, createUserWithEmailAndPassword, onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from 'https://www.gstatic.com/firebasejs/12.8.0/firebase-auth.js';

import { firebaseConfig, sourceUrl } from './firebase-config.js';

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const login = document.querySelector('#login');
const profile = document.querySelector('#profile');
const error = document.querySelector('#error');
const authorizePanel = document.querySelector('#authorize-panel');
const authorization = new URLSearchParams(location.search);
const authorizationRequest = {
	redirectUri: authorization.get('redirect_uri'),
	state: authorization.get('state'),
	codeChallenge: authorization.get('code_challenge'),
	codeChallengeMethod: authorization.get('code_challenge_method')
};
const hasAuthorizationRequest = !!(authorizationRequest.redirectUri && authorizationRequest.state && authorizationRequest.codeChallenge && authorizationRequest.codeChallengeMethod === 'S256');
let createAccount = false;
if (typeof sourceUrl === 'string' && /^https:\/\//i.test(sourceUrl)) { document.querySelector('#account-source').href = sourceUrl; }

document.querySelector('#create-account').addEventListener('click', event => {
	createAccount = !createAccount;
	document.querySelector('#login h1').textContent = createAccount ? 'Create your account' : 'Sign in to Agni';
	document.querySelector('.primary').textContent = createAccount ? 'Create account' : 'Continue';
	event.currentTarget.textContent = createAccount ? 'I already have an account' : 'Create an account';
});
document.querySelector('#login-form').addEventListener('submit', async event => {
	event.preventDefault();
	error.textContent = '';
	const email = document.querySelector('#email').value.trim();
	const password = document.querySelector('#password').value;
	try {
		if (createAccount) await createUserWithEmailAndPassword(auth, email, password);
		else await signInWithEmailAndPassword(auth, email, password);
	} catch (cause) {
		error.textContent = cause.code === 'auth/operation-not-allowed' ? 'Email and password sign-in is not enabled for this Firebase project yet.' : cause.message;
	}
});
document.querySelector('#reset-password').addEventListener('click', async event => {
	const button = event.currentTarget;
	const email = document.querySelector('#email');
	const status = document.querySelector('#reset-status');
	if (!email.value.trim() || !email.checkValidity()) {
		status.textContent = 'Enter your email to request a password reset.';
		email.focus();
		return;
	}
	button.disabled = true;
	try { await sendPasswordResetEmail(auth, email.value.trim()); }
	catch (cause) {
		if (cause.code !== 'auth/user-not-found') { status.textContent = 'A reset could not be requested. Try again later.'; return; }
	} finally { button.disabled = false; }
	status.textContent = 'If an account exists for this address, you’ll receive a reset email.';
});
document.querySelector('#sign-out').addEventListener('click', () => signOut(auth));
document.querySelector('#cancel-authorize').addEventListener('click', () => location.assign('/'));
document.querySelector('#authorize-app').addEventListener('click', async event => {
	const button = event.currentTarget;
	button.disabled = true;
	document.querySelector('#authorize-error').textContent = '';
	try {
		const user = auth.currentUser;
		if (!user || !hasAuthorizationRequest) throw new Error('This authorization request is incomplete. Return to Agni and try again.');
		const response = await fetch('/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...authorizationRequest, idToken: await user.getIdToken() }) });
		const result = await response.json();
		if (!response.ok || typeof result.callbackUrl !== 'string') throw new Error(result.error || 'Agni could not authorize this sign-in.');
		location.assign(result.callbackUrl);
	} catch (cause) {
		document.querySelector('#authorize-error').textContent = cause instanceof Error ? cause.message : String(cause);
		button.disabled = false;
	}
});
async function loadUsage(user) {
	const total = document.querySelector('#usage-total');
	const lastUse = document.querySelector('#last-editor-use');
	const message = document.querySelector('#usage-error');
	message.textContent = '';
	try {
		const response = await fetch('/oauth/usage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'read', idToken: await user.getIdToken() }) });
		const usage = await response.json();
		if (!response.ok) throw new Error(usage.error || 'Usage is temporarily unavailable.');
		total.textContent = new Intl.NumberFormat().format(usage.approximateTokens || 0);
		lastUse.textContent = usage.lastEditorUse ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(usage.lastEditorUse)) : 'Not yet recorded';
	} catch (cause) {
		total.textContent = '—';
		lastUse.textContent = 'Unavailable';
		message.textContent = cause instanceof Error ? cause.message : 'Usage is temporarily unavailable.';
	}
}
onAuthStateChanged(auth, user => {
	login.hidden = !!user;
	profile.hidden = !user;
	if (user) {
		document.querySelector('#profile-email').textContent = user.email || 'Agni account';
		authorizePanel.hidden = !hasAuthorizationRequest;
		void loadUsage(user);
	} else { authorizePanel.hidden = true; }
});
