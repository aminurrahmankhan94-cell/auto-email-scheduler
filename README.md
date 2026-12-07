# MailPilot — Auto Email Scheduler

A flat-root React/Vite frontend with a Node/Express API, Firebase Authentication, Cloud Firestore, and a persistent Resend email worker.

## Project layout

- `main.jsx`, `style.css`, `firebase-client.js`, `index.html` — frontend
- `index.js`, `auth.js`, `firebase-admin.js`, `worker.js` — backend API and email worker
- `firestore.rules` — Firestore client rules
- `.github/workflows/deploy-pages.yml` — GitHub Pages deployment
- `client.env.example`, `server.env.example` — environment variable examples

There is no Firebase Storage dependency. Attachments are intentionally disabled so the app does not require a Firebase Storage Blaze upgrade.

## Hosting

GitHub Pages hosts only the frontend. Run the backend as a persistent Node service on Railway (not as a cron job).

Railway service settings:

- Root directory: repository root
- Build command: `npm install`
- Start command: `npm start`
- Expected listening port: Railway's `PORT` value (defaults to `8080` locally)

The public health endpoint is `/health`. It checks both the HTTP API and a Firestore read. A healthy response is:

```json
{"ok":true,"api":"ok","firestore":"ok"}
```

The production frontend currently points to `https://auto-email-scheduler-production.up.railway.app`. Change `API_BASE_URL` near the top of `main.jsx` if the Railway domain changes.

## GitHub Pages configuration

In repository Settings → Pages, select **GitHub Actions** as the source.

In Settings → Secrets and variables → Actions → Variables, set these repository variables:

- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`

The repository-specific Pages base path is inserted by the workflow. The production API URL is defined in the frontend code, so a missing API URL variable cannot break the build.

## Firebase configuration

1. Use the Firebase project that matches the service account `project_id`.
2. Enable Google Authentication and Cloud Firestore.
3. Add `aminurrahmankhan94-cell.github.io` under Firebase Authentication → Settings → Authorized domains.
4. Apply `firestore.rules` in Firestore → Rules.
5. In Google Cloud IAM, grant the Firebase Admin SDK service account the **Cloud Datastore User** role (`roles/datastore.user`).

The server uses the Firebase Admin SDK. Client Firestore rules stay closed because all application database access is made by the authenticated backend.

## Railway environment variables

Set these variables in Railway:

- `CLIENT_ORIGIN=https://aminurrahmankhan94-cell.github.io`
- `FIREBASE_SERVICE_ACCOUNT_JSON` — the complete private service-account JSON, stored only as a Railway secret
- `FIREBASE_PROJECT_ID=auto-email-scheduler`
- `RESEND_API_KEY` — Resend API key, stored only as a Railway secret
- `RESEND_FROM=onboarding@resend.dev` for the Resend test setup
- `RESEND_TEST_MODE=true`
- `RESEND_TEST_RECIPIENT` — the authorized test recipient in your Resend account
- `GLOBAL_SEND_GAP_MS=5000`
- `WORKER_POLL_MS=1500`

Do not place service-account JSON or Resend API keys in GitHub source files. Never share the private key in screenshots or chat.

## Resend sending limits

The safe default is test mode. In test mode the worker only sends to `RESEND_TEST_RECIPIENT`. To send to other recipients, first verify a domain you control in Resend, use a sender address on that domain, and then set `RESEND_TEST_MODE=false`. Never spoof a sender identity.

The worker enforces a minimum five-second gap between successful sends and also respects a schedule's longer recipient delay. Delivery timing is best-effort and depends on Railway and Resend availability; it is not a hard real-time guarantee.

Only schedule messages for recipients who have agreed to receive them. The app supports plain-text messages and does not currently support attachments.

## Local development

1. Copy `client.env.example` to `.env` and fill in the Firebase web configuration.
2. `VITE_API_BASE_URL` is not required. For a different API URL, change the `API_BASE_URL` constant in `main.jsx`.
3. Set backend values from `server.env.example` in the shell environment or a private `.env` file.
4. Run `npm install`, then `npm run dev` for the frontend.
5. Run `npm start` for the backend.
