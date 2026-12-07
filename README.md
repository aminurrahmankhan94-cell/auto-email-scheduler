# Auto Email Scheduler — Flat Root Edition

This edition keeps frontend and backend source files together in the repository root. No `client/`, `server/`, or `firebase/` source folders are needed. The only folder is `.github/workflows/`, which GitHub requires for Actions workflows.

## Root layout
- `index.html`, `main.jsx`, `style.css`, `firebase-client.js`: React/Vite frontend
- `index.js`, `auth.js`, `worker.js`, `firebase-admin.js`: Express API and persistent email worker
- `package.json`, `vite.config.js`: shared dependencies and build configuration
- `firestore.rules`, `storage.rules`: Firebase rules
- `.github/workflows/deploy-pages.yml`: automatic GitHub Pages build/deploy
- `client.env.example`, `server.env.example`: environment variable templates

## Important hosting note
GitHub Pages hosts only the frontend. The API and worker must run as an always-on Node service (for example Railway). In Railway set the service root directory to `/` (repository root), build command `npm install`, and start command `npm start`. Do not use a cron service for the 5-second worker.

## GitHub Pages setup
In repository Settings → Pages, choose GitHub Actions as the source. In Settings → Secrets and variables → Actions → Variables, add: `VITE_API_BASE_URL`, `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`. The workflow sets the correct repository base path automatically.

## Railway environment variables
Copy the keys from `server.env.example` into Railway Variables: `PORT`, `CLIENT_ORIGIN`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIREBASE_STORAGE_BUCKET`, `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_TEST_MODE`, `RESEND_TEST_RECIPIENT`, `GLOBAL_SEND_GAP_MS`, `WORKER_POLL_MS`, `MAX_ATTACHMENT_BYTES`. Never commit real secrets or service-account JSON. Set `CLIENT_ORIGIN` to the GitHub Pages URL.

## Firebase
Enable Google Authentication, Firestore, and Storage. Add the GitHub Pages domain to Authentication → Settings → Authorized domains. Apply the root-level `firestore.rules` and `storage.rules` in Firebase Console.

## Resend
The project defaults to test mode and can send only to the configured test recipient. To send to arbitrary recipients, verify a domain you control in Resend and then set `RESEND_TEST_MODE=false` and `RESEND_FROM` to an address on that verified domain. Never spoof another sender.

## Local development
- Frontend: `npm install`, then `npm run dev`
- Backend: set server variables from `server.env.example`, then `npm start` (or `npm run server:dev`)
- Set `VITE_API_BASE_URL=http://localhost:8080` in your local frontend environment.

## Sending interval
The worker enforces at least 5 seconds between sends globally and also respects each schedule's `intervalSeconds` when it is larger. Timing depends on host/provider uptime and is best-effort, not hard real-time. Only send to people who agreed to receive the messages.
