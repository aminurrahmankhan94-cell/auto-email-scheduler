import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onAuthStateChanged, signInWithPopup, signOut } from "firebase/auth";
import { auth, googleProvider } from "./firebase-client.js";
import "./style.css";

// The production API address is explicit so a missing GitHub Actions variable
// cannot silently generate a broken frontend build.
const API_BASE_URL = "https://auto-email-scheduler-production.up.railway.app";
const EMPTY_FORM = {
  name: "",
  recipients: "",
  subject: "",
  text: "",
  intervalSeconds: 5,
  repeat: false,
  replyTo: ""
};
const EMPTY_TEMPLATE = { name: "", subject: "", text: "" };
const NAV_ITEMS = [
  { id: "dashboard", label: "Dashboard", icon: "▦" },
  { id: "compose", label: "New schedule", icon: "＋" },
  { id: "templates", label: "Templates", icon: "▤" },
  { id: "history", label: "History", icon: "◷" }
];

function formatDate(timestamp) {
  if (!timestamp) return "—";
  const date = timestamp.seconds
    ? new Date(timestamp.seconds * 1000)
    : timestamp._seconds
      ? new Date(timestamp._seconds * 1000)
      : new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function App() {
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [data, setData] = useState({
    totalSchedules: 0,
    activeSchedules: 0,
    sentCount: 0,
    failedCount: 0,
    schedules: [],
    history: []
  });
  const [templates, setTemplates] = useState([]);
  const [tab, setTab] = useState("dashboard");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState(null);
  const [backendHealth, setBackendHealth] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [template, setTemplate] = useState(EMPTY_TEMPLATE);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(
      auth,
      nextUser => {
        setUser(nextUser);
        setAuthReady(true);
        setAuthError("");
      },
      error => {
        setAuthReady(true);
        setAuthError(error.message || "Could not check your sign-in session.");
      }
    );
    return unsubscribe;
  }, []);

  async function apiRequest(path, options = {}) {
    if (!user) throw new Error("Please sign in first.");

    const token = await user.getIdToken();
    let response;

    try {
      response = await fetch(API_BASE_URL + path, {
        method: options.method || "GET",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token
        },
        body: options.body ? JSON.stringify(options.body) : undefined
      });
    } catch (error) {
      if (error instanceof TypeError || error.message === "Failed to fetch") {
        throw new Error(
          "Backend-এর সঙ্গে সংযোগ করা যাচ্ছে না। Railway service, CLIENT_ORIGIN এবং CORS পরীক্ষা করুন। API: " + API_BASE_URL
        );
      }
      throw error;
    }

    const responseText = await response.text();
    let payload = {};
    try {
      payload = responseText ? JSON.parse(responseText) : {};
    } catch {
      throw new Error("Backend থেকে সঠিক JSON response আসেনি (HTTP " + response.status + ").");
    }

    if (!response.ok) {
      throw new Error(payload.error || "Request failed (HTTP " + response.status + ").");
    }

    return payload;
  }

  async function checkBackend() {
    try {
      const response = await fetch(API_BASE_URL + "/health");
      const result = await response.json();
      setBackendHealth({ ...result, httpStatus: response.status });
      return result;
    } catch {
      const result = { ok: false, api: "unreachable", firestore: "unknown", code: "NETWORK_OR_CORS" };
      setBackendHealth(result);
      return result;
    }
  }

  async function refreshDashboard(showLoading = false) {
    if (!user) return;
    if (showLoading) setLoading(true);

    try {
      const [dashboard, savedTemplates] = await Promise.all([
        apiRequest("/api/dashboard"),
        apiRequest("/api/templates")
      ]);
      setData(dashboard);
      setTemplates(savedTemplates);
      setNotice(null);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not load dashboard data." });
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    if (!user) {
      setBackendHealth(null);
      return undefined;
    }

    let active = true;
    const refresh = async () => {
      if (!active) return;
      await refreshDashboard(false);
    };
    const health = async () => {
      const result = await checkBackend();
      if (active && result.ok === false && result.firestore === "error") {
        setNotice({
          type: "error",
          message: "Backend চালু আছে, কিন্তু Firestore সংযোগ ব্যর্থ। Health check code: " + (result.code || "unknown")
        });
      }
    };

    setLoading(true);
    refreshDashboard(true);
    health();
    const dataTimer = window.setInterval(refresh, 20000);
    const healthTimer = window.setInterval(health, 45000);

    return () => {
      active = false;
      window.clearInterval(dataTimer);
      window.clearInterval(healthTimer);
    };
  }, [user]);

  async function handleSignIn() {
    setAuthBusy(true);
    setAuthError("");
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      setAuthError(error.message || "Google sign-in could not be completed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      await signOut(auth);
      setData({ totalSchedules: 0, activeSchedules: 0, sentCount: 0, failedCount: 0, schedules: [], history: [] });
      setTemplates([]);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not sign out." });
    }
  }

  async function createSchedule(event) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);

    const recipients = form.recipients
      .split(/[,;\n]+/)
      .map(value => value.trim())
      .filter(Boolean);

    try {
      await apiRequest("/api/schedules", {
        method: "POST",
        body: { ...form, recipients, intervalSeconds: Number(form.intervalSeconds) }
      });
      setForm(EMPTY_FORM);
      setNotice({ type: "success", message: "Email schedule created successfully." });
      setTab("dashboard");
      await refreshDashboard(false);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not create schedule." });
    } finally {
      setBusy(false);
    }
  }

  async function toggleSchedule(schedule) {
    setBusy(true);
    try {
      await apiRequest("/api/schedules/" + encodeURIComponent(schedule.id), {
        method: "PATCH",
        body: { status: schedule.status === "active" ? "paused" : "active" }
      });
      await refreshDashboard(false);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not update schedule." });
    } finally {
      setBusy(false);
    }
  }

  async function deleteSchedule(schedule) {
    if (!window.confirm("Delete this schedule permanently?")) return;
    setBusy(true);
    try {
      await apiRequest("/api/schedules/" + encodeURIComponent(schedule.id), { method: "DELETE" });
      setNotice({ type: "success", message: "Schedule deleted." });
      await refreshDashboard(false);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not delete schedule." });
    } finally {
      setBusy(false);
    }
  }

  async function saveTemplate(event) {
    event.preventDefault();
    setBusy(true);
    try {
      await apiRequest("/api/templates", { method: "POST", body: template });
      setTemplate(EMPTY_TEMPLATE);
      setNotice({ type: "success", message: "Template saved." });
      await refreshDashboard(false);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not save template." });
    } finally {
      setBusy(false);
    }
  }

  async function deleteTemplate(item) {
    if (!window.confirm("Delete this template?")) return;
    setBusy(true);
    try {
      await apiRequest("/api/templates/" + encodeURIComponent(item.id), { method: "DELETE" });
      setNotice({ type: "success", message: "Template deleted." });
      await refreshDashboard(false);
    } catch (error) {
      setNotice({ type: "error", message: error.message || "Could not delete template." });
    } finally {
      setBusy(false);
    }
  }

  function applyTemplate(id) {
    const selected = templates.find(item => item.id === id);
    if (selected) {
      setForm(current => ({ ...current, subject: selected.subject || "", text: selected.text || "" }));
    }
  }

  if (!authReady) {
    return <main className="center-screen"><div className="loader" /><p>Checking secure sign-in…</p></main>;
  }

  if (!user) {
    return (
      <main className="login-screen">
        <section className="login-card">
          <div className="brand-mark">✉</div>
          <p className="eyebrow">MAILPILOT · EMAIL AUTOMATION</p>
          <h1>Send emails on your schedule.</h1>
          <p className="login-copy">Create recipient schedules, reuse templates, and monitor delivery from one secure workspace.</p>
          <button className="primary-button login-button" onClick={handleSignIn} disabled={authBusy}>
            {authBusy ? "Connecting…" : "Continue with Google"}
          </button>
          {authError && <div className="notice error-notice">{authError}</div>}
          <p className="fine-print">Sign in with an authorized Google account. Only send emails to recipients who have agreed to receive them.</p>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-lockup"><span className="brand-mark small-mark">✉</span><span>MailPilot</span></div>
        <div className="account-card">
          <div className="avatar">{(user.email || "U").charAt(0).toUpperCase()}</div>
          <div className="account-copy"><strong>{user.displayName || "Your account"}</strong><span>{user.email}</span></div>
        </div>
        <nav className="main-nav" aria-label="Main navigation">
          {NAV_ITEMS.map(item => (
            <button
              key={item.id}
              className={tab === item.id ? "nav-item selected" : "nav-item"}
              onClick={() => setTab(item.id)}
            >
              <span className="nav-icon">{item.icon}</span><span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note"><span className="online-dot" /> Secure workspace</div>
          <button className="nav-item signout-button" onClick={handleSignOut}><span className="nav-icon">↪</span><span>Sign out</span></button>
        </div>
      </aside>

      <main className="main-content">
        <header className="page-header">
          <div>
            <p className="eyebrow">EMAIL AUTOMATION</p>
            <h1>{NAV_ITEMS.find(item => item.id === tab)?.label || "Dashboard"}</h1>
          </div>
          <div className="header-actions">
            <span className="user-chip">{user.email}</span>
            <button className="icon-button" onClick={() => { refreshDashboard(true); checkBackend(); }} aria-label="Refresh data" title="Refresh data">↻</button>
          </div>
        </header>

        {notice && (
          <div className={"notice " + (notice.type === "error" ? "error-notice" : notice.type === "success" ? "success-notice" : "")} role="status">
            <span>{notice.message}</span>
            <button className="notice-close" onClick={() => setNotice(null)} aria-label="Dismiss message">×</button>
          </div>
        )}

        <section className={backendHealth?.ok ? "connection-banner connected" : "connection-banner disconnected"}>
          <div className="connection-indicator" />
          <div className="connection-copy">
            <strong>{backendHealth?.ok ? "Backend and Firestore connected" : backendHealth?.firestore === "error" ? "Firestore connection needs attention" : "Checking backend connection"}</strong>
            <span>{backendHealth?.ok ? "Your dashboard can communicate with the email service." : backendHealth?.code === "NETWORK_OR_CORS" ? "The browser cannot reach the Railway API. Check the Railway service and CORS origin." : backendHealth?.code ? "Health check code: " + backendHealth.code : "Checking the API and Firestore service…"}</span>
          </div>
          <button className="text-button" onClick={checkBackend}>Test connection</button>
        </section>

        {tab === "dashboard" && (
          <>
            <div className="stat-grid">
              <StatCard label="Total schedules" value={data.totalSchedules} icon="▦" />
              <StatCard label="Active schedules" value={data.activeSchedules} icon="◉" />
              <StatCard label="Emails sent" value={data.sentCount} icon="↗" />
              <StatCard label="Failed attempts" value={data.failedCount} icon="!" />
            </div>
            <section className="panel">
              <div className="panel-heading">
                <div><p className="eyebrow">YOUR QUEUE</p><h2>Schedules</h2></div>
                <button className="primary-button" onClick={() => setTab("compose")}>＋ New schedule</button>
              </div>
              {loading ? <LoadingLine /> : <ScheduleList schedules={data.schedules} onToggle={toggleSchedule} onDelete={deleteSchedule} busy={busy} />}
            </section>
            <section className="panel">
              <div className="panel-heading"><div><p className="eyebrow">LATEST UPDATES</p><h2>Recent activity</h2></div></div>
              <HistoryTable rows={(data.history || []).slice(0, 6)} />
            </section>
          </>
        )}

        {tab === "compose" && (
          <section className="panel form-panel">
            <div className="panel-heading"><div><p className="eyebrow">CREATE A DELIVERY QUEUE</p><h2>New email schedule</h2></div></div>
            <form onSubmit={createSchedule} className="app-form">
              <label>Schedule name<input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} placeholder="Weekly customer update" maxLength="100" /></label>
              <label>Recipients <span className="field-hint">Separate addresses with commas, semicolons, or new lines · up to 100</span><textarea required rows="4" value={form.recipients} onChange={event => setForm({ ...form, recipients: event.target.value })} placeholder="person@example.com, another@example.com" /></label>
              <label>Use a saved template
                <select defaultValue="" onChange={event => applyTemplate(event.target.value)}>
                  <option value="">Choose a template…</option>
                  {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label>Email subject<input required value={form.subject} onChange={event => setForm({ ...form, subject: event.target.value })} maxLength="300" placeholder="Your subject line" /></label>
              <label>Message<textarea required rows="7" value={form.text} onChange={event => setForm({ ...form, text: event.target.value })} maxLength="20000" placeholder="Write your email message…" /></label>
              <div className="form-row">
                <label>Delay between recipients (seconds)<input type="number" min="5" max="86400" value={form.intervalSeconds} onChange={event => setForm({ ...form, intervalSeconds: event.target.value })} /></label>
                <label>Reply-to address (optional)<input type="email" value={form.replyTo} onChange={event => setForm({ ...form, replyTo: event.target.value })} placeholder="replies@example.com" /></label>
              </div>
              <label className="checkbox-label"><input type="checkbox" checked={form.repeat} onChange={event => setForm({ ...form, repeat: event.target.checked })} /><span>Repeat continuously after the last recipient</span></label>
              <div className="form-footnote">The first email is queued immediately. The worker enforces a minimum 5-second global gap between successful sends.</div>
              <div className="form-actions"><button className="secondary-button" type="button" onClick={() => setForm(EMPTY_FORM)}>Clear form</button><button className="primary-button" type="submit" disabled={busy}>{busy ? "Creating…" : "Create schedule"}</button></div>
            </form>
          </section>
        )}

        {tab === "templates" && (
          <>
            <section className="panel form-panel">
              <div className="panel-heading"><div><p className="eyebrow">REUSABLE CONTENT</p><h2>Create a template</h2></div></div>
              <form onSubmit={saveTemplate} className="app-form">
                <label>Template name<input required value={template.name} onChange={event => setTemplate({ ...template, name: event.target.value })} maxLength="100" placeholder="Welcome message" /></label>
                <label>Subject<input required value={template.subject} onChange={event => setTemplate({ ...template, subject: event.target.value })} maxLength="300" /></label>
                <label>Message<textarea required rows="5" value={template.text} onChange={event => setTemplate({ ...template, text: event.target.value })} maxLength="20000" /></label>
                <div className="form-actions"><span className="field-hint">Templates are saved privately to your account.</span><button className="primary-button" disabled={busy}>{busy ? "Saving…" : "Save template"}</button></div>
              </form>
            </section>
            <section className="panel">
              <div className="panel-heading"><div><p className="eyebrow">YOUR LIBRARY</p><h2>Saved templates</h2></div></div>
              <TemplateList templates={templates} onDelete={deleteTemplate} busy={busy} />
            </section>
          </>
        )}

        {tab === "history" && (
          <section className="panel">
            <div className="panel-heading"><div><p className="eyebrow">DELIVERY RECORD</p><h2>Sending history</h2></div></div>
            <HistoryTable rows={data.history || []} />
            <p className="table-footnote">The table shows the latest 100 recorded delivery attempts.</p>
          </section>
        )}

        <footer className="page-footer">MailPilot · Authorized email delivery only · Powered by Firebase and Resend</footer>
      </main>
    </div>
  );
}

function StatCard({ label, value, icon }) {
  return <article className="stat-card"><span className="stat-icon">{icon}</span><span className="stat-label">{label}</span><strong>{Number(value || 0).toLocaleString()}</strong></article>;
}

function LoadingLine() {
  return <div className="loading-line"><div className="loader small-loader" />Loading your schedules…</div>;
}

function ScheduleList({ schedules, onToggle, onDelete, busy }) {
  if (!schedules?.length) return <div className="empty-state"><span className="empty-icon">✉</span><strong>No schedules yet</strong><p>Create your first email schedule to start building your queue.</p></div>;

  return (
    <div className="schedule-list">
      {schedules.map(schedule => (
        <article className="schedule-row" key={schedule.id}>
          <div className="schedule-main">
            <strong>{schedule.name || "Untitled schedule"}</strong>
            <span>{schedule.recipients?.length || 0} recipients <i>·</i> every {schedule.intervalSeconds || 5}s <i>·</i> {schedule.repeat ? "Repeating" : "One pass"}</span>
            {schedule.lastError && <small className="schedule-error">{schedule.lastError}</small>}
          </div>
          <span className={"status-pill " + (schedule.status || "")}>{schedule.status || "unknown"}</span>
          <div className="row-actions">
            {schedule.status !== "completed" && <button className="secondary-button compact-button" disabled={busy} onClick={() => onToggle(schedule)}>{schedule.status === "active" ? "Pause" : "Resume"}</button>}
            <button className="danger-button compact-button" disabled={busy} onClick={() => onDelete(schedule)}>Delete</button>
          </div>
        </article>
      ))}
    </div>
  );
}

function TemplateList({ templates, onDelete, busy }) {
  if (!templates?.length) return <div className="empty-state"><span className="empty-icon">▤</span><strong>No saved templates</strong><p>Save a frequently used message to reuse it when creating schedules.</p></div>;
  return <div className="template-list">{templates.map(item => <article className="template-row" key={item.id}><div><strong>{item.name}</strong><span>{item.subject}</span></div><button className="danger-button compact-button" disabled={busy} onClick={() => onDelete(item)}>Delete</button></article>)}</div>;
}

function HistoryTable({ rows }) {
  if (!rows?.length) return <div className="empty-state compact-empty"><strong>No delivery activity yet</strong><p>Successful sends and failed attempts will appear here.</p></div>;
  return (
    <div className="table-scroll"><table className="history-table"><thead><tr><th>Recipient</th><th>Subject</th><th>Status</th><th>Time</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.id}><td>{row.recipient || "—"}</td><td>{row.subject || "—"}</td><td><span className={"status-pill " + (row.status || "")}>{row.status || "unknown"}</span>{row.error && <small className="table-error">{row.error}</small>}</td><td>{formatDate(row.sentAt)}</td></tr>)}
    </tbody></table></div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
