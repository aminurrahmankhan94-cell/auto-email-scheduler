import { db, bucket, admin } from "./firebase-admin.js";
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);
const GAP = Math.max(5000, Number(process.env.GLOBAL_SEND_GAP_MS || 5000));
const POLL = Math.max(500, Number(process.env.WORKER_POLL_MS || 1000));
const TEST_MODE = String(process.env.RESEND_TEST_MODE || "true").toLowerCase() === "true";
let lastSendAt = 0;
let busy = false;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sendOne(doc) {
  const schedule = doc.data();
  const ref = doc.ref;
  if (schedule.status !== "active") return;

  const recipients = schedule.recipients || [];
  let index = Number(schedule.recipientIndex || 0);
  if (!recipients.length) {
    await ref.update({ status: "paused", lastError: "No recipients configured" });
    return;
  }
  if (index >= recipients.length) {
    if (schedule.repeat) index = 0;
    else {
      await ref.update({ status: "completed", completedAt: admin.firestore.FieldValue.serverTimestamp() });
      return;
    }
  }

  const to = recipients[index];
  if (TEST_MODE && to.toLowerCase() !== (process.env.RESEND_TEST_RECIPIENT || "").toLowerCase()) {
    await ref.update({
      status: "paused",
      lastError: "Resend test mode only permits RESEND_TEST_RECIPIENT. Verify a sending domain for other recipients."
    });
    return;
  }

  const attachments = [];
  for (const item of (schedule.attachments || [])) {
    const [buffer] = await bucket.file(item.path).download();
    attachments.push({ filename: item.name, content: buffer.toString("base64") });
  }

  const result = await resend.emails.send({
    from: process.env.RESEND_FROM || "onboarding@resend.dev",
    to: [to],
    subject: schedule.subject,
    html: schedule.html || undefined,
    text: schedule.text || undefined,
    replyTo: schedule.replyTo || undefined,
    attachments
  });

  if (result.error) throw new Error(result.error.message || "Resend send failed");

  await db.collection("users").doc(doc.ref.parent.parent.id).collection("history").add({
    scheduleId: ref.id, recipient: to, subject: schedule.subject,
    providerId: result.data?.id || null, status: "sent",
    sentAt: admin.firestore.FieldValue.serverTimestamp()
  });

  const nextIndex = index + 1;
  const done = nextIndex >= recipients.length && !schedule.repeat;
  await ref.update({
    recipientIndex: nextIndex,
    status: done ? "completed" : "active",
    nextRunAt: done ? null : admin.firestore.Timestamp.fromMillis(Date.now() + Math.max(GAP, Number(schedule.intervalSeconds || 5) * 1000)),
    lastSentAt: admin.firestore.FieldValue.serverTimestamp(),
    lastError: null,
    ...(done ? { completedAt: admin.firestore.FieldValue.serverTimestamp() } : {})
  });
}

async function tick() {
  if (busy || !process.env.RESEND_API_KEY) return;
  busy = true;
  try {
    const wait = GAP - (Date.now() - lastSendAt);
    if (wait > 0) return;
    const due = await db.collectionGroup("schedules")
      .where("status", "==", "active")
      .where("nextRunAt", "<=", admin.firestore.Timestamp.now())
      .orderBy("nextRunAt", "asc").limit(1).get();

    if (due.empty) return;
    const doc = due.docs[0];
    try {
      await sendOne(doc);
      lastSendAt = Date.now();
    } catch (err) {
      const s = doc.data();
      const attempts = Number(s.attempts || 0) + 1;
      await doc.ref.update({
        attempts,
        lastError: String(err.message || err).slice(0, 500),
        nextRunAt: admin.firestore.Timestamp.fromMillis(Date.now() + Math.min(300000, 5000 * (2 ** Math.min(attempts, 6))))
      });
      console.error("Email send failed:", err.message);
    }
  } catch (err) {
    console.error("Worker tick failed:", err.message);
  } finally {
    busy = false;
  }
}

export function startWorker() {
  console.log(`Email worker started; global gap ${GAP}ms`);
  setInterval(tick, POLL);
}
