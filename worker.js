
import { randomUUID } from "node:crypto";
import { db, admin } from "./firebase-admin.js";
import { Resend } from "resend";

const resend = new Resend(
  process.env.RESEND_API_KEY || "missing-resend-api-key"
);

const GAP_MS = Math.max(
  5000,
  Number(process.env.GLOBAL_SEND_GAP_MS || 5000)
);

const POLL_MS = Math.max(
  1000,
  Number(process.env.WORKER_POLL_MS || 3000)
);

const CLAIM_MS = 2 * 60 * 1000;

const TEST_MODE =
  String(process.env.RESEND_TEST_MODE || "true").toLowerCase() !== "false";

let lastSuccessfulSendAt = 0;
let workerBusy = false;
let intervalHandle = null;

function timestampMillis(value) {
  if (value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  if (value instanceof Date) {
    return value.getTime();
  }

  return null;
}

function logWorkerError(label, error) {
  console.error(label, {
    code: error?.code ?? null,
    message: error?.message ?? String(error),
    details: error?.details ?? null,
    stack: error?.stack ?? null
  });
}

async function claimSchedule(reference) {
  const claimId = randomUUID();

  return db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);

    if (!snapshot.exists) {
      return null;
    }

    const schedule = snapshot.data();
    const now = Date.now();

    const nextRun = timestampMillis(schedule.nextRunAt);
    const claimUntil = timestampMillis(schedule.workerClaimUntil);

    if (
      schedule.status !== "active" ||
      nextRun === null ||
      nextRun > now ||
      (claimUntil !== null && claimUntil > now)
    ) {
      return null;
    }

    transaction.update(reference, {
      workerClaimId: claimId,
      workerClaimUntil: admin.firestore.Timestamp.fromMillis(
        now + CLAIM_MS
      )
    });

    return {
      claimId,
      schedule,
      userId: reference.parent.parent.id
    };
  });
}

async function pauseClaimedSchedule(reference, claimId, message) {
  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);

    if (
      !snapshot.exists ||
      snapshot.data().workerClaimId !== claimId
    ) {
      return;
    }

    transaction.update(reference, {
      status: "paused",
      nextRunAt: null,
      lastError: String(message).slice(0, 500),
      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function recordFailedAttempt(
  reference,
  claim,
  recipient,
  error
) {
  const historyReference = db
    .collection("users")
    .doc(claim.userId)
    .collection("history")
    .doc();

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);

    if (
      !snapshot.exists ||
      snapshot.data().workerClaimId !== claim.claimId
    ) {
      return;
    }

    const current = snapshot.data();

    const attempts = Number(current.attempts || 0) + 1;

    const delay = Math.min(
      300000,
      5000 * (2 ** Math.min(attempts, 6))
    );

    const errorMessage = String(
      error?.message || error
    ).slice(0, 500);

    transaction.create(historyReference, {
      scheduleId: reference.id,
      recipient: recipient || "",
      subject: claim.schedule.subject || "",
      status: "failed",
      error: errorMessage,
      sentAt: admin.firestore.FieldValue.serverTimestamp()
    });

    transaction.update(reference, {
      attempts,
      lastError: errorMessage,

      nextRunAt:
        current.status === "active"
          ? admin.firestore.Timestamp.fromMillis(
              Date.now() + delay
            )
          : null,

      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function recordSuccessfulSend(
  reference,
  claim,
  recipient,
  recipientIndex
) {
  const historyReference = db
    .collection("users")
    .doc(claim.userId)
    .collection("history")
    .doc();

  await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(reference);

    if (
      !snapshot.exists ||
      snapshot.data().workerClaimId !== claim.claimId
    ) {
      return;
    }

    const current = snapshot.data();

    const recipients = Array.isArray(current.recipients)
      ? current.recipients
      : [];

    const nextIndex = recipientIndex + 1;

    const cycleComplete = nextIndex >= recipients.length;

    const completed = cycleComplete && !current.repeat;

    const nextRecipientIndex =
      cycleComplete && current.repeat ? 0 : nextIndex;

    const nextRunAt =
      !completed && current.status === "active"
        ? admin.firestore.Timestamp.fromMillis(
            Date.now() +
              Math.max(
                GAP_MS,
                Number(current.intervalSeconds || 5) * 1000
              )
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

      ...(completed
        ? {
            completedAt:
              admin.firestore.FieldValue.serverTimestamp()
          }
        : {}),

      workerClaimId: admin.firestore.FieldValue.delete(),
      workerClaimUntil: admin.firestore.FieldValue.delete()
    });
  });
}

async function processSchedule(candidate) {
  const claim = await claimSchedule(candidate.ref);

  if (!claim) {
    return false;
  }

  const schedule = claim.schedule;

  const recipients = Array.isArray(schedule.recipients)
    ? schedule.recipients
    : [];

  let recipientIndex = Number(schedule.recipientIndex || 0);

  if (!recipients.length) {
    await pauseClaimedSchedule(
      candidate.ref,
      claim.claimId,
      "No recipient addresses are configured."
    );

    return false;
  }

  if (recipientIndex >= recipients.length) {
    if (schedule.repeat) {
      recipientIndex = 0;
    } else {
      await pauseClaimedSchedule(
        candidate.ref,
        claim.claimId,
        "All recipients have already been processed."
      );

      return false;
    }
  }

  const recipient = String(
    recipients[recipientIndex] || ""
  ).trim().toLowerCase();

  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    await pauseClaimedSchedule(
      candidate.ref,
      claim.claimId,
      "Invalid recipient email address."
    );

    return false;
  }

  if (TEST_MODE) {
    const testRecipient = String(
      process.env.RESEND_TEST_RECIPIENT || ""
    ).trim().toLowerCase();

    if (!testRecipient || recipient !== testRecipient) {
      await pauseClaimedSchedule(
        candidate.ref,
        claim.claimId,
        "Resend test mode only permits RESEND_TEST_RECIPIENT. Verify your sending domain before sending to other recipients."
      );

      return false;
    }
  }

  if (!schedule.subject || !schedule.text) {
    await pauseClaimedSchedule(
      candidate.ref,
      claim.claimId,
      "Email subject or message is missing."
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
      throw new Error(
        result.error.message || "Resend email sending failed."
      );
    }

    await recordSuccessfulSend(
      candidate.ref,
      claim,
      recipient,
      recipientIndex
    );

    lastSuccessfulSendAt = Date.now();

    console.info(
      "[WORKER] Email sent successfully:",
      candidate.ref.id,
      recipient
    );

    return true;

  } catch (error) {
    logWorkerError("[WORKER] Email processing failed:", error);

    try {
      await recordFailedAttempt(
        candidate.ref,
        claim,
        recipient,
        error
      );
    } catch (recordError) {
      logWorkerError(
        "[WORKER] Could not record failed attempt:",
        recordError
      );
    }

    return false;
  }
}

async function tick() {
  if (workerBusy || !process.env.RESEND_API_KEY) {
    return;
  }

  const remainingGap =
    GAP_MS - (Date.now() - lastSuccessfulSendAt);

  if (remainingGap > 0) {
    return;
  }

  workerBusy = true;

  try {
    /*
      Index-free queue scan:
      First read users, then read each user's schedules.
      This avoids the collectionGroup + nextRunAt query
      that can trigger a missing-index FAILED_PRECONDITION.
    */

    const usersSnapshot = await db.collection("users").get();

    const now = Date.now();
    const dueSchedules = [];

    for (const userDocument of usersSnapshot.docs) {
      const schedulesSnapshot = await userDocument.ref
        .collection("schedules")
        .get();

      for (const scheduleDocument of schedulesSnapshot.docs) {
        const schedule = scheduleDocument.data();

        if (schedule.status !== "active") {
          continue;
        }

        const nextRun = timestampMillis(schedule.nextRunAt);

        if (nextRun === null || nextRun > now) {
          continue;
        }

        const claimUntil = timestampMillis(
          schedule.workerClaimUntil
        );

        if (claimUntil !== null && claimUntil > now) {
          continue;
        }

        dueSchedules.push({
          ref: scheduleDocument.ref,
          id: scheduleDocument.id,
          nextRun
        });
      }
    }

    dueSchedules.sort((a, b) => a.nextRun - b.nextRun);

    for (const candidate of dueSchedules) {
      const sent = await processSchedule(candidate);

      if (sent) {
        break;
      }
    }

  } catch (error) {
    logWorkerError("[WORKER] Queue check failed:", error);

  } finally {
    workerBusy = false;
  }
}

export function startWorker() {
  if (intervalHandle) {
    return;
  }

  if (!process.env.RESEND_API_KEY) {
    console.warn(
      "[WORKER] RESEND_API_KEY is missing. Email delivery is disabled."
    );

    return;
  }

  console.info(
    "[WORKER] Started. Minimum global send gap: " +
      GAP_MS +
      "ms"
  );

  void tick();

  intervalHandle = setInterval(() => {
    void tick();
  }, POLL_MS);

  intervalHandle.unref?.();
}
