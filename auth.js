import { auth } from "./firebase-admin.js";

export async function requireUser(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Sign in required" });
    const decoded = await auth.verifyIdToken(token);
    if (!decoded.email_verified) return res.status(403).json({ error: "Verify your email first" });
    req.user = { uid: decoded.uid, email: decoded.email || "" };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired sign-in token" });
  }
}
