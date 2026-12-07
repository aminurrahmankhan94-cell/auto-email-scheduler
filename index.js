import "dotenv/config";
import express from "express";
import cors from "cors";
import { db, admin } from "./firebase-admin.js";
import { requireUser } from "./auth.js";
import { startWorker } from "./worker.js";

const app = express();
app.disable("x-powered-by");

const PORT = Number(process.env.PORT || 8080);
const DEFAULT_CLIENT_ORIGIN = "https://aminurrahmankhan94-cell.github.io";

function normalizeOrigin(value) {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

const configuredOrigins = (process.env.CLIENT_ORIGIN || "")
  .split(",")
  .map(value => normalizeOrigin(value.trim()))
  .filter(Boolean);

const allowedOrigins = new Set([
  DEFAULT_CLIENT_ORIGIN,
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  ...configuredOrigins
]);

const corsOptions = {
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(normalizeOrigin(origin))) {
      return callback(null, true);
    }

    console.warn("[CORS] Rejected browser origin:", origin);
    return callback(new Error("Origin not allowed by backend CORS configuration."));
  },
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type"],
  maxAge: 86400
};

app.use((req, res, next) => {
  if (req.path === "/health" || req.path.startsWith("/api/")) {
    console.info("[HTTP]", req.method, req.path, "origin=" + (req.get("origin") || "direct"));
  }
  next();
});

app.use(cors(corsOptions));
app.use(express.json({ limit: "1mb" }));

const asyncRoute = handler => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

const userCollection = (uid, name) =>
  db.collection("users").doc(uid).collection(name);

function sendFirestoreError(res, error) {
  console.error("[API] Firestore operation failed:", error.code || error.message);

  const code = String(error.code || "");
  if (code === "7" || code === "PERMISSION_DENIED" || code === "permission-denied") {
    return res.status(503).json({
      error: "Firestore access is denied. Check that the Firebase Admin service account has the Cloud Datastore User role."
    });
  }

  if (code === "5" || code === "NOT_FOUND" || code === "not-found") {
    return res.status(503).json({
      error: "The Firestore database is unavailable. Check that it has been created in this Firebase project."
    });
  }

  return res.status(500).json({ error: "The server could not complete this request. Please try again." });
}

app.get("/", (_req, res) => {
  res.json({ service: "Auto Email Scheduler API", healthCheck: "/health" });
});

// This check verifies both the Express server and its Firestore permission.
app.get("/health", asyncRoute(async (_req, res) => {
  try {
    await db.collection("_system_health").doc("connection-check").get();
    return res.json({ ok: true, api: "ok", firestore: "ok" });
  } catch (error) {
    console.error("[HEALTH] Firestore check failed:", error.code || error.message);
    return res.status(503).json({
      ok: false,
      api: "ok",
      firestore: "error",
      code: error.code || "FIRESTORE_UNAVAILABLE"
    });
  }
}));

app.use("/api", requireUser);

app.get("/api/dashboard", asyncRoute(async (req, res) => {
  const schedulesRef = userCollection(req.user.uid, "schedules");
  const historyRef = userCollection(req.user.uid, "history");

  try {
    const [scheduleSnapshot, historySnapshot, sentCountSnapshot, failedCountSnapshot] =
      await Promise.all([
        schedulesRef.orderBy("createdAt", "desc").get(),
        historyRef.orderBy("sentAt", "desc").limit(100).get(),
        historyRef.where("status", "==", "sent").count().get(),
        historyRef.where("status", "==", "failed").count().get()
      ]);

    const schedules = scheduleSnapshot.docs.map(document => ({
      id: document.id,
      ...document.data()
    }));

    const history = historySnapshot.docs.map(document => ({
      id: document.id,
      ...document.data()
    }));

    return res.json({
      totalSchedules: schedules.length,
      activeSchedules: schedules.filter(item => item.status === "active").length,
      sentCount: sentCountSnapshot.data().count,
      failedCount: failedCountSnapshot.data().count,
      schedules,
      history
    });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.get("/api/templates", asyncRoute(async (req, res) => {
  try {
    const snapshot = await userCollection(req.user.uid, "templates")
      .orderBy("updatedAt", "desc")
      .get();

    return res.json(snapshot.docs.map(document => ({
      id: document.id,
      ...document.data()
    })));
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.post("/api/templates", asyncRoute(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const subject = String(req.body.subject || "").trim();
  const text = String(req.body.text || "").trim();

  if (!name || !subject || !text) {
    return res.status(400).json({ error: "Template name, subject, and message are required." });
  }

  if (name.length > 100 || subject.length > 300 || text.length > 20000) {
    return res.status(400).json({ error: "One or more template fields are too long." });
  }

  try {
    const reference = await userCollection(req.user.uid, "templates").add({
      name,
      subject,
      text,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return res.status(201).json({ id: reference.id });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.delete("/api/templates/:id", asyncRoute(async (req, res) => {
  try {
    const reference = userCollection(req.user.uid, "templates").doc(req.params.id);
    const document = await reference.get();

    if (!document.exists) {
      return res.status(404).json({ error: "Template not found." });
    }

    await reference.delete();
    return res.json({ ok: true });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.post("/api/schedules", asyncRoute(async (req, res) => {
  const name = String(req.body.name || "Untitled schedule").trim().slice(0, 100);
  const subject = String(req.body.subject || "").trim();
  const text = String(req.body.text || "").trim();
  const rawRecipients = Array.isArray(req.body.recipients)
    ? req.body.recipients
    : String(req.body.recipients || "").split(/[,;\n]+/);

  const recipients = [...new Set(
    rawRecipients
      .map(value => String(value).trim().toLowerCase())
      .filter(Boolean)
  )];

  const invalidRecipients = recipients.filter(
    address => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)
  );

  if (!recipients.length) {
    return res.status(400).json({ error: "Add at least one recipient email address." });
  }

  if (invalidRecipients.length) {
    return res.status(400).json({
      error: "Please correct these email addresses: " + invalidRecipients.slice(0, 5).join(", ")
    });
  }

  if (recipients.length > 100) {
    return res.status(400).json({ error: "A schedule can contain up to 100 recipients." });
  }

  if (!subject || !text) {
    return res.status(400).json({ error: "Email subject and message are required." });
  }

  if (subject.length > 300 || text.length > 20000) {
    return res.status(400).json({ error: "The email subject or message is too long." });
  }

  const requestedInterval = Number(req.body.intervalSeconds || 5);
  const intervalSeconds = Number.isFinite(requestedInterval)
    ? Math.max(5, Math.min(86400, Math.floor(requestedInterval)))
    : 5;

  try {
    const reference = await userCollection(req.user.uid, "schedules").add({
      name,
      recipients,
      recipientIndex: 0,
      subject,
      text,
      replyTo: String(req.body.replyTo || "").trim().slice(0, 254),
      intervalSeconds,
      repeat: Boolean(req.body.repeat),
      status: "active",
      attempts: 0,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      nextRunAt: admin.firestore.Timestamp.fromMillis(Date.now() + 1000),
      lastError: null
    });

    return res.status(201).json({ id: reference.id });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.patch("/api/schedules/:id", asyncRoute(async (req, res) => {
  const status = req.body.status;

  if (!["active", "paused"].includes(status)) {
    return res.status(400).json({ error: "Schedule status must be active or paused." });
  }

  try {
    const reference = userCollection(req.user.uid, "schedules").doc(req.params.id);
    const document = await reference.get();

    if (!document.exists) {
      return res.status(404).json({ error: "Schedule not found." });
    }

    await reference.update({
      status,
      nextRunAt: status === "active"
        ? admin.firestore.Timestamp.fromMillis(Date.now() + 1000)
        : null,
      lastError: null
    });

    return res.json({ ok: true });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.delete("/api/schedules/:id", asyncRoute(async (req, res) => {
  try {
    const reference = userCollection(req.user.uid, "schedules").doc(req.params.id);
    const document = await reference.get();

    if (!document.exists) {
      return res.status(404).json({ error: "Schedule not found." });
    }

    await reference.delete();
    return res.json({ ok: true });
  } catch (error) {
    return sendFirestoreError(res, error);
  }
}));

app.use((req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) return;

  if (error.message && error.message.includes("CORS")) {
    return res.status(403).json({ error: "This website origin is not allowed by the backend." });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({ error: "Request is too large." });
  }

  if (error instanceof SyntaxError && error.status === 400) {
    return res.status(400).json({ error: "Request body contains invalid JSON." });
  }

  console.error("[API] Unexpected error:", error);
  return res.status(500).json({ error: "Unexpected server error. Check the backend logs." });
});

const server = app.listen(PORT, () => {
  console.info("API listening on " + PORT);
  startWorker();
});

server.on("error", error => {
  console.error("[SERVER] Failed to start:", error);
  process.exitCode = 1;
});
