
import { auth, db, admin } from "./firebase-admin.js";

export async function requireUser(req, res, next) {
  const authorization = req.get("authorization") || "";

  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";

  if (!token) {
    return res.status(401).json({
      error: "Please sign in to continue."
    });
  }

  let decoded;

  try {
    decoded = await auth.verifyIdToken(token);
  } catch (error) {
    console.warn(
      "[AUTH] Token verification failed:",
      error.code || error.message
    );

    return res.status(401).json({
      error: "Your sign-in session is invalid or expired. Please sign in again."
    });
  }

  if (decoded.email_verified === false) {
    return res.status(403).json({
      error: "Please verify your email address first."
    });
  }

  const user = {
    uid: decoded.uid,
    email: decoded.email || "",
    name: decoded.name || ""
  };

  // Ensure the parent user document exists.
  // The worker needs this document to discover schedules.
  try {
    await db.collection("users").doc(user.uid).create({
      ...user,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (error) {
    const code = String(error?.code || "").toLowerCase();

    const alreadyExists =
      code === "6" ||
      code === "already_exists" ||
      code === "already-exists";

    if (!alreadyExists) {
      console.error(
        "[AUTH] Could not ensure user document:",
        error.code || error.message
      );

      return res.status(503).json({
        error: "Could not initialize your account in Firestore. Please try again."
      });
    }
  }

  req.user = user;

  return next();
}
