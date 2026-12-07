import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { onAuthStateChanged, signInWithPopup, signOut } from "firebase/auth";
import { ref, uploadBytes } from "firebase/storage";
import { auth, googleProvider, storage } from "./firebase-client.js";
import "./style.css";

const API = import.meta.env.VITE_API_BASE_URL;
function App() {
  const [user, setUser] = useState(null), [data, setData] = useState({ schedules: [], history: [] });
  const [templates, setTemplates] = useState([]), [tab, setTab] = useState("dashboard");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [form, setForm] = useState({ name:"", recipients:"", subject:"", text:"", intervalSeconds:5, repeat:false, replyTo:"" });
  const [template, setTemplate] = useState({ name:"", subject:"", text:"" });
  const [files, setFiles] = useState([]);

  useEffect(() => onAuthStateChanged(auth, setUser), []);
  async function api(path, options={}) {
    const token = await user.getIdToken();
    const res = await fetch(`${API}${path}`, { ...options, headers: { ...(options.body instanceof FormData ? {} : {"Content-Type":"application/json"}), Authorization:`Bearer ${token}`, ...options.headers } });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || "Request failed");
    return json;
  }
  async function refresh() {
    if (!user) return;
    try { const [d,t] = await Promise.all([api("/api/dashboard"), api("/api/templates")]); setData(d); setTemplates(t); }
    catch(e) { setNotice(e.message); }
  }
  useEffect(() => { refresh(); const id=setInterval(refresh, 8000); return ()=>clearInterval(id); }, [user]);
  async function createSchedule(e) {
    e.preventDefault(); setBusy(true); setNotice("");
    try {
      let attachments=[];
      if(files.length) {
        const fd=new FormData(); files.forEach(f=>fd.append("files",f));
        const up=await api("/api/attachments",{method:"POST",body:fd}); attachments=up.attachments;
      }
      await api("/api/schedules",{method:"POST",body:JSON.stringify({...form,recipients:form.recipients.split(/[,\n;]/).map(x=>x.trim()).filter(Boolean),attachments})});
      setForm({...form,name:"",recipients:"",subject:"",text:""}); setFiles([]); setNotice("Schedule created."); await refresh();
    } catch(e) { setNotice(e.message); } finally { setBusy(false); }
  }
  async function toggle(s) {
    try { await api(`/api/schedules/${s.id}`,{method:"PATCH",body:JSON.stringify({status:s.status==="active"?"paused":"active"})}); await refresh(); }
    catch(e){setNotice(e.message);}
  }
  async function remove(s) { if(!confirm("Delete this schedule?")) return; await api(`/api/schedules/${s.id}`,{method:"DELETE"}); refresh(); }
  async function saveTemplate(e) {
    e.preventDefault();
    try { await api("/api/templates",{method:"POST",body:JSON.stringify(template)}); setTemplate({name:"",subject:"",text:""}); setNotice("Template saved."); refresh(); }
    catch(e){setNotice(e.message);}
  }
  function useTemplate(id) {
    const t=templates.find(x=>x.id===id); if(t) setForm(f=>({...f,subject:t.subject,text:t.text}));
  }

  if(!user) return <main className="login"><div className="brand">✉</div><h1>Auto Email Scheduler</h1><p>Schedule authorized emails with a secure queue.</p><button onClick={()=>signInWithPopup(auth,googleProvider)}>Continue with Google</button><small>Sign in with a verified Google account.</small></main>;
  return <div className="app">
    <aside><div className="brand">✉ <b>MailPilot</b></div><div className="profile"><div className="avatar">{user.email?.[0]?.toUpperCase()}</div><div><b>{user.displayName||"User"}</b><small>{user.email}</small></div></div>
      {["dashboard","compose","templates","history"].map(x=><button className={tab===x?"nav active":"nav"} onClick={()=>setTab(x)} key={x}>{x[0].toUpperCase()+x.slice(1)}</button>)}
      <button className="nav logout" onClick={()=>signOut(auth)}>Sign out</button>
    </aside>
    <main className="content"><header><div><span className="eyebrow">EMAIL AUTOMATION</span><h1>{tab==="compose"?"Create schedule":tab[0].toUpperCase()+tab.slice(1)}</h1></div><div className="user-pill">{user.email}</div></header>
      {notice && <div className="notice" onClick={()=>setNotice("")}>{notice}　×</div>}
      {tab==="dashboard" && <>
        <div className="cards"><Stat label="Total schedules" value={data.totalSchedules||0}/><Stat label="Active schedules" value={data.activeSchedules||0}/><Stat label="Emails sent" value={data.sentCount||0}/><Stat label="Failed" value={data.failedCount||0}/></div>
        <section className="panel"><div className="panel-head"><h2>Schedules</h2><button onClick={()=>setTab("compose")}>＋ New schedule</button></div><ScheduleList data={data.schedules||[]} toggle={toggle} remove={remove}/></section>
        <section className="panel"><h2>Recent activity</h2><History rows={(data.history||[]).slice(0,6)}/></section>
      </>}
      {tab==="compose" && <section className="panel form-panel"><h2>New email schedule</h2><form onSubmit={createSchedule}>
        <label>Schedule name<input value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="Weekly update"/></label>
        <label>Recipients <small>Separate addresses with commas or new lines</small><textarea required value={form.recipients} onChange={e=>setForm({...form,recipients:e.target.value})} placeholder="person@example.com, another@example.com"/></label>
        <label>Use template<select defaultValue="" onChange={e=>useTemplate(e.target.value)}><option value="">Choose a saved template…</option>{templates.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label>
        <label>Subject<input required value={form.subject} onChange={e=>setForm({...form,subject:e.target.value})}/></label>
        <label>Message<textarea required rows="7" value={form.text} onChange={e=>setForm({...form,text:e.target.value})}/></label>
        <div className="two"><label>Delay between recipients (seconds)<input type="number" min="5" max="86400" value={form.intervalSeconds} onChange={e=>setForm({...form,intervalSeconds:Number(e.target.value)})}/></label><label>Attachments (max 5, 8 MB each)<input type="file" multiple onChange={e=>setFiles([...e.target.files])}/></label></div>
        <label className="check"><input type="checkbox" checked={form.repeat} onChange={e=>setForm({...form,repeat:e.target.checked})}/> Repeat continuously after all recipients are processed</label>
        <button disabled={busy}>{busy?"Creating…":"Start schedule"}</button>
      </form></section>}
      {tab==="templates" && <><section className="panel"><h2>Create template</h2><form onSubmit={saveTemplate}><label>Name<input required value={template.name} onChange={e=>setTemplate({...template,name:e.target.value})}/></label><label>Subject<input required value={template.subject} onChange={e=>setTemplate({...template,subject:e.target.value})}/></label><label>Message<textarea required value={template.text} onChange={e=>setTemplate({...template,text:e.target.value})}/></label><button>Save template</button></form></section><section className="panel"><h2>Saved templates</h2>{templates.map(t=><div className="template-row" key={t.id}><div><b>{t.name}</b><small>{t.subject}</small></div><button className="danger" onClick={async()=>{await api(`/api/templates/${t.id}`,{method:"DELETE"});refresh();}}>Delete</button></div>)}</section></>}
      {tab==="history" && <section className="panel"><h2>Sending history</h2><History rows={data.history||[]}/></section>}
      <footer>MailPilot · Authorized email delivery only · Worker checks queue continuously</footer>
    </main>
  </div>;
}
function Stat({label,value}){return <div className="stat"><small>{label}</small><strong>{value}</strong></div>}
function ScheduleList({data,toggle,remove}){return data.length?data.map(s=><div className="schedule-row" key={s.id}><div className="grow"><b>{s.name}</b><small>{s.recipients?.length||0} recipients · every {s.intervalSeconds||5}s · {s.repeat?"Repeating":"One pass"}</small>{s.lastError&&<small className="error">{s.lastError}</small>}</div><span className={`status ${s.status}`}>{s.status}</span><button className="secondary" onClick={()=>toggle(s)}>{s.status==="active"?"Pause":"Resume"}</button><button className="danger" onClick={()=>remove(s)}>Delete</button></div>):<p className="empty">No schedules yet. Create your first one.</p>}
function History({rows}){return rows.length?<div className="table-wrap"><table><thead><tr><th>Recipient</th><th>Subject</th><th>Status</th><th>Sent</th></tr></thead><tbody>{rows.map(r=><tr key={r.id}><td>{r.recipient}</td><td>{r.subject}</td><td><span className={`status ${r.status}`}>{r.status}</span></td><td>{r.sentAt?.seconds?new Date(r.sentAt.seconds*1000).toLocaleString():"—"}</td></tr>)}</tbody></table></div>:<p className="empty">No email history yet.</p>}
createRoot(document.getElementById("root")).render(<App/>);
