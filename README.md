# Auto Email Scheduler

A GitHub-ready React + Express + Firebase + Resend email scheduler.

## Important Resend limitation (no custom domain)
This project starts in **Resend test mode**. It sends from `onboarding@resend.dev` and restricts recipients to the email address on your Resend account (`RESEND_TEST_RECIPIENT`). It cannot send to arbitrary Gmail recipients until you verify a domain in Resend and set `RESEND_TEST_MODE=false`. Sender identity must be authorized; do not impersonate another person's address.

## Features
- Firebase Google sign-in
- Dashboard counters, schedules, send history
- Multiple schedules and multiple recipients
- Pause/resume and delete schedules
- Reusable email templates
- File attachments stored in Firebase Storage
- Persistent worker; one recipient is processed at a time, at least 5 seconds apart globally
- Retry on transient provider errors; server-side auth and secrets

## Architecture
- `client/`: React/Vite dashboard (host on GitHub Pages if desired)
- `server/`: Express API and always-on worker (deploy to Railway or another Node host)
- Firestore: schedules, templates, history
- Firebase Storage: attachments
- Resend: email delivery

GitHub Pages is static hosting only. The worker/API must run continuously on a server. Railway cron is not suitable for 5-second execution (its cron minimum is 5 minutes); deploy `server` as an always-on service.

## 1. Firebase setup
1. Create a Firebase project.
2. Enable Authentication -> Google provider.
3. Create a Cloud Firestore database.
4. Enable Firebase Storage.
5. Add your local and deployed frontend domains to Authentication -> Settings -> Authorized domains.
6. Create a service account in Project Settings -> Service accounts. Keep the JSON private.
7. Deploy rules from `firebase/firestore.rules` and `firebase/storage.rules` (or paste them in Firebase console).

## 2. Resend setup
1. Create a Resend account and API key.
2. Copy the email address associated with your Resend account into `RESEND_TEST_RECIPIENT`.
3. Leave `RESEND_TEST_MODE=true` and `RESEND_FROM=onboarding@resend.dev` for testing.
4. To send to multiple real recipients: buy/use a domain you control, verify it in Resend (DNS records), set `RESEND_FROM` to an address at that verified domain, set `RESEND_TEST_MODE=false`, and remove `RESEND_TEST_RECIPIENT` (or leave it unused).

## 3. Configure server
Copy `server/.env.example` to `server/.env` and fill:
- `FIREBASE_SERVICE_ACCOUNT_JSON`: the complete service-account JSON on one line
- `FIREBASE_STORAGE_BUCKET`: e.g. `your-project.firebasestorage.app` (copy exact value from Firebase)
- `RESEND_API_KEY`
- `RESEND_TEST_RECIPIENT`
- `CLIENT_ORIGIN`: deployed frontend URL (comma-separated origins allowed)

Install and run:
```bash
cd server
npm install
npm run dev
```
The API listens on `PORT` (default 8080) and the worker starts in the same process.

## 4. Configure client
Copy `client/.env.example` to `client/.env` and fill Firebase Web App values plus `VITE_API_BASE_URL=http://localhost:8080`.

```bash
cd client
npm install
npm run dev
```

## 5. Deploy
- Push this repository to GitHub.
- Deploy `server/` as a Railway Node service from the GitHub repository. Set root directory to `server`, build command `npm install`, start command `npm start`, and add all server environment variables. Use an always-on service, not a cron job.
- Deploy `client/` to GitHub Pages or another static host. For GitHub Pages, set `VITE_BASE_PATH=/REPOSITORY_NAME/`, add the Firebase variables and `VITE_API_BASE_URL` as GitHub Actions secrets/variables. A simple alternative is to deploy `client/` to Vercel/Netlify.
- In Firebase Auth, add the final frontend URL to Authorized domains.
- In Resend, verify your domain before production delivery.

## Scheduling behavior
`intervalSeconds` is the delay between individual recipient sends for a schedule. The worker also enforces a global minimum 5-second gap between all sends. Multiple schedules therefore share the same global queue. Timing is best-effort and depends on hosting/provider uptime; it is not a hard real-time guarantee.

## Safety
Only email recipients who have agreed to receive your messages. Use a clear sender identity, include a working reply-to address, honor unsubscribe requests, and avoid unsolicited bulk mail. Never commit `.env`, service-account JSON, API keys, or tokens.

## GitHub Pages workflow
The included `.github/workflows/deploy-pages.yml` builds and deploys `client/` on pushes to `main`. In repository Settings -> Secrets and variables -> Actions -> Variables, add all `VITE_*` values shown in the workflow, including `VITE_API_BASE_URL` pointing to your deployed API. The frontend Firebase web config is public configuration; never put server secrets there.

## Firestore index
The worker uses a collection-group query on `schedules` with `status` and `nextRunAt`. If Firestore reports a missing index, follow its generated console link to create the suggested collection-group composite index.
