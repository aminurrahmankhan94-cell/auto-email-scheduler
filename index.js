import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { db, bucket, admin } from "./firebase-admin.js";
import { requireUser } from "./auth.js";
import { startWorker } from "./worker.js";

const app = express();
const origins = (process.env.CLIENT_ORIGIN || "http://localhost:5173").split(",").map(x => x.trim());
app.use(cors({ origin: (origin, cb) => !origin || origins.includes(origin) ? cb(null, true) : cb(new Error("Origin not allowed")) }));
app.use(express.json({ limit: "1mb" }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: Number(process.env.MAX_ATTACHMENT_BYTES || 8388608), files: 5 } });

app.get("/health", (_req, res) => res.json({ ok: true }));
app.use("/api", requireUser);

const userRef = uid => db.collection("users").doc(uid);
app.get("/api/dashboard", async (req, res) => {
  const u = userRef(req.user.uid);
  const [s, h] = await Promise.all([u.collection("schedules").get(), u.collection("history").orderBy("sentAt", "desc").limit(100).get()]);
  const schedules = s.docs.map(d => ({ id: d.id, ...d.data() }));
  res.json({
    totalSchedules: schedules.length,
    activeSchedules: schedules.filter(x => x.status === "active").length,
    sentCount: h.size,
    failedCount: h.docs.filter(d => d.data().status === "failed").length,
    schedules,
    history: h.docs.map(d => ({ id: d.id, ...d.data() }))
  });
});

app.post("/api/attachments", upload.array("files", 5), async (req, res) => {
  try {
    const uploaded = [];
    for (const file of (req.files || [])) {
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
      const path = `users/${req.user.uid}/attachments/${randomUUID()}-${safeName}`;
      await bucket.file(path).save(file.buffer, { metadata: { contentType: file.mimetype } });
      uploaded.push({ name: safeName, path, size: file.size, contentType: file.mimetype });
    }
    res.json({ attachments: uploaded });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/templates", async (req, res) => {
  const snap = await userRef(req.user.uid).collection("templates").get();
  res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
});
app.post("/api/templates", async (req, res) => {
  const { name, subject, text, html } = req.body;
  if (!name || !subject || (!text && !html)) return res.status(400).json({ error: "Name, subject and message are required" });
  const ref = await userRef(req.user.uid).collection("templates").add({ name, subject, text: text || "", html: html || "", updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  res.json({ id: ref.id });
});
app.delete("/api/templates/:id", async (req, res) => {
  await userRef(req.user.uid).collection("templates").doc(req.params.id).delete();
  res.json({ ok: true });
});

app.post("/api/schedules", async (req, res) => {
  const { name, recipients, subject, text, html, intervalSeconds, repeat, replyTo, attachments } = req.body;
  const list = [...new Set((recipients || []).map(x => String(x).trim().toLowerCase()).filter(Boolean))];
  if (!list.length || !subject || (!text && !html)) return res.status(400).json({ error: "Recipients, subject and message are required" });
  if (list.length > 100) return res.status(400).json({ error: "Maximum 100 recipients per schedule" });
  const interval = Math.max(5, Math.min(86400, Number(intervalSeconds || 5)));
  const validAttachments = (attachments || []).filter(a => typeof a.path === "string" && a.path.startsWith(`users/${req.user.uid}/attachments/`));
  const ref = await userRef(req.user.uid).collection("schedules").add({
    name: name || "Untitled schedule", recipients: list, recipientIndex: 0,
    subject, text: text || "", html: html || "", replyTo: replyTo || "",
    intervalSeconds: interval, repeat: Boolean(repeat), attachments: validAttachments,
    status: "active", attempts: 0, createdAt: admin.firestore.FieldValue.serverTimestamp(),
    nextRunAt: admin.firestore.Timestamp.fromMillis(Date.now() + 1000)
  });
  res.json({ id: ref.id });
});
app.patch("/api/schedules/:id", async (req, res) => {
  const status = req.body.status;
  if (!["active", "paused"].includes(status)) return res.status(400).json({ error: "Invalid status" });
  await userRef(req.user.uid).collection("schedules").doc(req.params.id).update({
    status, nextRunAt: status === "active" ? admin.firestore.Timestamp.fromMillis(Date.now() + 1000) : null,
    lastError: null
  });
  res.json({ ok: true });
});
app.delete("/api/schedules/:id", async (req, res) => {
  await userRef(req.user.uid).collection("schedules").doc(req.params.id).delete();
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || "Server error" });
});
const port = Number(process.env.PORT || 8080);
app.listen(port, () => console.log(`API listening on ${port}`));
startWorker();
