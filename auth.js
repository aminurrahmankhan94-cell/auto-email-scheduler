import { auth } from "./firebase-admin.js";

export async function requireUser(req, res, next) {
  const authorization = req.get("authorization") || "";
  const token = authorization.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length).trim()
    : "";

  if (!token) {
    return res.status(401).json({ error: "Please sign in to continue." });
  }

  try {
    const decoded = await auth.verifyIdToken(token);

    if (decoded.email_verified === false) {
      return res.status(403).json({ error: "Please verify your email address first." });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || "",
      name: decoded.name || ""
    };

    return next();
  } catch (error) {
    console.warn("[AUTH] Token verification failed:", error.code || error.message);
    return res.status(401).json({
      error: "Your sign-in session is invalid or expired. Please sign in again."
    });
  }
}
