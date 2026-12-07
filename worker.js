import { randomUUID } from "node:crypto";
import { db, admin } from "./firebase-admin.js";
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY || "missing-resend-api-key");
const GAP_MS = Math.max(5000, Number(process.env.GLOBAL_SEND_GAP_MS || 5000));
const POLL_MS = Math.max(1000, Number(process.env.WORKER_POLL_MS || 1500));
const CLAIM_MS = 2 * 60 * 1000;
const TEST_MODE = String(process.env.RESEND_TEST_MODE || "true").toLowerCase() !== "false";

let lastSuccessfulSendAt = 0;
let workerBusy = false;
let intervalHandle = null;

const timestampMillis = value =>
  value && typeof value.toMillis === "function" ? value.toMillis() : 0;

async function claimSchedule(reference) {
  const claimId = randomUUID();

  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists) return null;

    const schedule = snapshot.data();
    const now = Date.now();

    if (
      schedule.status !== "active" ||
      timestampMillis(schedule.nextRunAt) > now ||
      timestampMillis(schedule.workerClaimUntil) > now
    ) {
      return null;
    }

    transaction.update(reference, {
      workerClaimId: claimId,
      workerClaimUntil: admin.firestore.Timestamp.fromMillis(now + CLAIM_MS)
    });

    return { claimId, schedule, userId: reference.parent.parent.id };
  });
}

async function pauseClaimedSchedule(reference, claimId, message) {
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists || snapshot.data().workerClaimId !== claimId) return;

    transaction.update(reference, {
      status: "paused",
      nextRunAt: null,
      lastError: message,
      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function recordFailedAttempt(reference, claim, recipient, error) {
  const historyReference = db.collection("users")
    .doc(claim.userId)
    .collection("history")
    .doc();

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists || snapshot.data().workerClaimId !== claim.claimId) return;

    const current = snapshot.data();
    const attempts = Number(current.attempts || 0) + 1;
    const delay = Math.min(300000, 5000 * (2 ** Math.min(attempts, 6)));

    transaction.create(historyReference, {
      scheduleId: reference.id,
      recipient: recipient || "",
      subject: claim.schedule.subject || "",
      status: "failed",
      error: String(error.message || error).slice(0, 500),
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    });

    transaction.update(reference, {
      attempts,
      lastError: String(error.message || error).slice(0, 500),
      nextRunAt: current.status === "active"
        ? admin.firestore.Timestamp.fromMillis(Date.now() + delay)
        : null,
      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function recordSuccessfulSend(reference, claim, recipient, recipientIndex) {
  const historyReference = db.collection("users")
    .doc(claim.userId)
    .collection("history")
    .doc();

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);
    if (!snapshot.exists || snapshot.data().workerClaimId !== claim.claimId) return;

    const current = snapshot.data();
    const recipients = Array.isArray(current.recipients) ? current.recipients : [];
    const nextIndex = recipientIndex + 1;
    const cycleComplete = nextIndex >= recipients.length;
    const completed = cycleComplete && !current.repeat;
    const nextRecipientIndex = cycleComplete && current.repeat ? 0 : nextIndex;
    const stillActive = current.status === "active";
    const nextRunAt = !completed && stillActive
      ? admin.firestore.Timestamp.fromMillis(
          Date.now() + Math.max(GAP_MS, Number(current.intervalSeconds || 5) * 1000)
        )
      : null;

    transaction.create(historyReference, {
      scheduleId: reference.id,
      recipient,
      subject: current.subject || claim.schedule.subject || "",
      status: "sent",
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    });

    transaction.update(reference, {
      recipientIndex: nextRecipientIndex,
      status: completed ? "completed" : current.status,
      nextRunAt,
      attempts: 0,
      lastError: null,
      lastSentAt: admin.firestore.FieldValue.serverTimestamp(),
      ...(completed ? { completedAt: admin.firestore.FieldValue.serverTimestamp() } : {}),
      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function processSchedule(candidate) {
  const claim = await claimSchedule(candidate.ref);
  if (!claim) return false;

  const schedule = claim.schedule;
  const recipients = Array.isArray(schedule.recipients) ? schedule.recipients : [];
  let recipientIndex = Number(schedule.recipientIndex || 0);

  if (!recipients.length) {
    await pauseClaimedSchedule(candidate.ref, claim.claimId, "No recipient addresses are configured.");
    return false;
  }

  if (recipientIndex >= recipients.length) {
    if (schedule.repeat) {
      recipientIndex = 0;
    } else {
      await pauseClaimedSchedule(candidate.ref, claim.claimId, "All recipients have already been processed.");
      return false;
    }
  }

  const recipient = String(recipients[recipientIndex] || "").trim().toLowerCase();

  if (TEST_MODE && recipient !== String(process.env.RESEND_TEST_RECIPIENT || "").trim().toLowerCase()) {
    await pauseClaimedSchedule(
      candidate.ref,
      claim.claimId,
      "Resend test mode only permits RESEND_TEST_RECIPIENT. Verify a sending domain and disable test mode before sending to other recipients."
    );
    return false;
  }

  try {
    const result = await resend.emails.send({
      from: process.env.RESEND_FROM || "onboarding@resend.dev",
      to: [recipient],
      subject: schedule.subject,
      text: schedule.text,
      replyTo: schedule.replyTo || undefined
    });

    if (result.error) {
      throw new Error(result.error.message || "Resend could not send this email.");
    }

    await recordSuccessfulSend(candidate.ref, claim, recipient, recipientIndex);
    lastSuccessfulSendAt = Date.now();
    console.info("[WORKER] Email sent for schedule", candidate.ref.id, "to", recipient);
    return true;
  } catch (error) {
    try {
      await recordFailedAttempt(candidate.ref, claim, recipient, error);
    } catch (recordError) {
      console.error("[WORKER] Could not record failed attempt:", recordError.code || recordError.message);
    }

    console.error("[WORKER] Email send failed:", error.message || error);
    return false;
  }
}

async function tick() {
  if (workerBusy || !process.env.RESEND_API_KEY) return;

  const remainingGap = GAP_MS - (Date.now() - lastSuccessfulSendAt);
  if (remainingGap > 0) return;

  workerBusy = true;

  try {
    // Filtering on one indexed field avoids requiring a composite Firestore index.
    const snapshot = await db.collectionGroup("schedules")
      .where("nextRunAt", "<=", admin.firestore.Timestamp.now())
      .get();

    const dueSchedules = snapshot.docs
      .filter(document => document.data().status === "active")
      .sort((a, b) =>
        timestampMillis(a.data().nextRunAt) - timestampMillis(b.data().nextRunAt)
      );

    for (const document of dueSchedules) {
      const sent = await processSchedule(document);
      if (sent) break;
    }
  } catch (error) {
    console.error("[WORKER] Queue check failed:", error.code || error.message);
  } finally {
    workerBusy = false;
  }
}

export function startWorker() {
  if (intervalHandle) return;

  if (!process.env.RESEND_API_KEY) {
    console.warn("[WORKER] RESEND_API_KEY is missing; email delivery is disabled.");
    return;
  }

  console.info("[WORKER] Started. Minimum global send gap: " + GAP_MS + "ms");
  intervalHandle = setInterval(tick, POLL_MS);
  intervalHandle.unref?.();
}
