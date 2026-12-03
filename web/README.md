# Optional Agni account service

The desktop and CLI run with your model provider alone. The desktop enables
account sign-in only when its launching environment sets `AGNI_ACCOUNT_ORIGIN`.
This directory contains the optional Firebase web app and uses the Functions
code in `../functions`.

For development, start with a separate Firebase project. Enable Email/Password
authentication, register a Web App, and put its browser configuration in
`web/public/firebase-config.js` using `firebase-config.example.js` as a template.
Set the complete Hosting origin in `functions/.env` as `AGNI_ACCOUNT_ORIGIN`.
Add the Hosting domain to Firebase Auth’s Authorized Domains and restrict the
browser key to the Firebase APIs the app uses. Keep service account and
deployment credentials in your local or CI credential store.

For email and password authentication, Firebase lists the Identity Toolkit
and Token Service APIs. Restrict the browser key to the production site and
test sign-in and token refresh after changing restrictions. Use a separate key
for development. See [Firebase’s API key guidance](https://firebase.google.com/docs/projects/api-keys#api-restrictions).

```sh
npm ci
firebase target:apply hosting agni-web "$FIREBASE_HOSTING_SITE" --project "$FIREBASE_PROJECT_ID"
firebase deploy --only hosting:agni-web,functions:agni-auth,firestore:rules --project "$FIREBASE_PROJECT_ID"
```

Point the desktop’s `AGNI_ACCOUNT_ORIGIN` at the same Hosting origin. Each
deployment should set `sourceUrl` in its browser configuration to the matching
source archive or commit. The usage value
is an approximate context-token count reported by the desktop. It is a usage
estimate for the account page.

Before offering accounts publicly, validate the Auth and Firestore emulator
flows, review retention and deletion, and set up abuse controls and budget
alerts for the deployment. See [Firebase’s security checklist](https://firebase.google.com/support/guides/security-checklist).
