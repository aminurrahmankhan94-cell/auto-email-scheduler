import admin from "firebase-admin";

const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

if (!rawServiceAccount) {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is required in the backend environment.");
}

let serviceAccount;
try {
  serviceAccount = JSON.parse(rawServiceAccount);
} catch {
  throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.");
}

if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) {
  throw new Error("Firebase service account JSON is missing project_id, client_email, or private_key.");
}

const expectedProjectId = (process.env.FIREBASE_PROJECT_ID || "auto-email-scheduler").trim();
if (expectedProjectId && expectedProjectId !== serviceAccount.project_id) {
  throw new Error("Firebase project mismatch: FIREBASE_PROJECT_ID does not match the service account project_id.");
}

if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      ...serviceAccount,
      private_key: serviceAccount.private_key.replace(/\\n/g, "\n")
    }),
    projectId: serviceAccount.project_id
  });
}

export const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

export const auth = admin.auth();
export { admin };
