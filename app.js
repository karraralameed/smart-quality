"use strict";
/* الجودة الذكية SQ — personal edition. Capture → classify (Gemini or on-device) → rename → PDF → Drive. */
const C = self.SQClassify;
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const DEFAULTS = { consent: "", gemini: false, geminiKey: "", geminiModel: "gemini-flash-latest", clientId: "",
  folderBase: "نشاطات سنة", yearly: true, naming: "subject-date", folderIds: {} };
const state = { view: "home", settings: loadSettings(), records: [], busy: "", error: "", draft: null, filter: "", q: "",
  online: navigator.onLine, token: null, tokenExp: 0, note: "" };

function loadSettings() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem("sq-settings") || "{}")); }
  catch (e) { return Object.assign({}, DEFAULTS); }
}
function saveSettings() { try { localStorage.setItem("sq-settings", JSON.stringify(state.settings)); } catch (e) {} }

/* ---------- storage (IndexedDB) ---------- */
let dbp = null;
function idb() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open("sq", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("records", { keyPath: "id" });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction("records", mode); const out = fn(t.objectStore("records"));
    t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error);
  });
}
async function loadRecords() {
  const all = await tx("readonly", (s) => s.getAll());
  state.records = (all || []).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}
const putRecord = (r) => tx("readwrite", (s) => s.put(r));
const delRecord = (id) => tx("readwrite", (s) => s.delete(id));

/* ---------- helpers ---------- */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag); let val;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "value") val = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "disabled" || k === "checked" || k === "hidden") e[k] = true;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat(3)) { if (c == null || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
  if (val !== undefined) e.value = val;
  return e;
}
const today = () => new Date().toISOString().slice(0, 10);
const arYear = (y) => String(y).replace(/\d/g, (d) => AR_DIGITS[d]);
function folderName(date) {
  const s = state.settings; const y = (date || today()).slice(0, 4);
  return s.yearly ? s.folderBase + " " + arYear(y) : s.folderBase;
}
function fileName(d) {
  const base = C.safeName(d.name);
  return (state.settings.naming === "subject" ? base : base + " " + (d.date || today())) + ".pdf";
}
function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error("decode")); };
    img.src = url;
  });
}
function drawScaled(img, max) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); return c;
}

/* ---------- classification ---------- */
let ocrWorker = null;
async function ocr(canvas) {
  if (!ocrWorker) {
    const parts = await Promise.all(["vendor/core.p1", "vendor/core.p2"].map((u) => fetch(u).then((r) => { if (!r.ok) throw new Error("core"); return r.arrayBuffer(); })));
    const core = URL.createObjectURL(new Blob(parts, { type: "text/javascript" })) + "#core.js";
    ocrWorker = await Tesseract.createWorker("ara", 1, {
      workerPath: new URL("vendor/worker.min.js", location.href).href,
      corePath: core, langPath: new URL("vendor", location.href).href, gzip: true
    });
  }
  const out = await ocrWorker.recognize(canvas);
  return out.data.text || "";
}
async function askGemini(jpegDataUrl) {
  const s = state.settings;
  const prompt = "هذه صورة كتاب رسمي عراقي. استخرج منه البيانات وأجب بكائن JSON واحد فقط بهذه الحقول: " +
    '{"name":"اسم قصير للملف من موضوع الكتاب مثل: شكر وتقدير، لجنة امتحانية، مشاركة بمؤتمر","kind":"واحد من: ' + C.KINDS.join("، ") +
    '","number":"عدد الكتاب","date":"تاريخه بصيغة YYYY-MM-DD","issuer":"الجهة المصدرة"}. اترك الحقل فارغاً إذا لم يظهر ولا تخمّن.';
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(s.geminiModel) + ":generateContent", {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": s.geminiKey },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: "image/jpeg", data: jpegDataUrl.split(",")[1] } }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 } })
  });
  if (!r.ok) throw new Error("gemini " + r.status);
  const j = await r.json();
  const text = (((j.candidates || [])[0] || {}).content || {}).parts.map((p) => p.text || "").join("");
  const o = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const str = (v) => (typeof v === "string" ? v.trim().slice(0, 120) : "");
  return { name: C.safeName(str(o.name) || str(o.kind)), kind: C.KINDS.includes(str(o.kind)) ? str(o.kind) : "أخرى",
    number: str(o.number), date: /^\d{4}-\d{2}-\d{2}$/.test(str(o.date)) ? str(o.date) : "", issuer: str(o.issuer), confidence: 0.9, by: "gemini" };
}
async function onFile(file) {
  if (!file || state.busy) return;
  state.error = ""; state.note = ""; state.busy = "جارٍ تجهيز الصورة…"; render();
  try {
    const img = await loadImage(file);
    const full = drawScaled(img, 2000);
    const jpeg = full.toDataURL("image/jpeg", 0.85);
    const thumb = drawScaled(img, 160).toDataURL("image/jpeg", 0.6);
    let res = null;
    const s = state.settings;
    if (s.gemini && s.geminiKey && navigator.onLine) {
      state.busy = "Gemini يقرأ الكتاب…"; render();
      try { res = await askGemini(drawScaled(img, 1600).toDataURL("image/jpeg", 0.8)); }
      catch (e) { state.note = "تعذّر الوصول إلى Gemini، فجرى الفرز على الهاتف."; }
    }
    if (!res) {
      state.busy = "يُقرأ الكتاب على الهاتف بلا إنترنت…"; render();
      try { res = Object.assign(C.classify(await ocr(full)), { issuer: "", by: "device" }); }
      catch (e) { res = { name: "كتاب", kind: "أخرى", number: "", date: "", issuer: "", confidence: 0, by: "none" };
        state.note = "تعذّرت القراءة الآلية. اختر النوع بنفسك."; }
    }
    if (!res.date) res.date = today();
    state.draft = Object.assign(res, { jpeg, thumb, w: full.width, h: full.height });
    state.view = "review";
  } catch (e) {
    state.error = e && e.message === "decode" ? "تعذّر فتح الصورة. التقطها مرة أخرى." : "حدث خطأ أثناء المعالجة. أعد المحاولة.";
  } finally { state.busy = ""; render(); }
}
function makePdf(d) {
  const J = self.jspdf.jsPDF; const pdf = new J({ unit: "pt", format: "a4", orientation: d.w > d.h ? "landscape" : "portrait" });
  const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
  const k = Math.min(pw / d.w, ph / d.h); const w = d.w * k, hh = d.h * k;
  pdf.addImage(d.jpeg, "JPEG", (pw - w) / 2, (ph - hh) / 2, w, hh);
  return pdf.output("blob");
}
async function saveDraft() {
  const d = state.draft; if (!d || state.busy) return;
  state.busy = "جارٍ الحفظ…"; render();
  try {
    const rec = { id: "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: new Date().toISOString(),
      name: C.safeName(d.name), kind: d.kind, date: d.date, number: d.number, issuer: d.issuer, by: d.by,
      file: fileName(d), folder: folderName(d.date), thumb: d.thumb, pdf: makePdf(d), synced: false, driveId: "" };
    await putRecord(rec); await loadRecords();
    state.draft = null; state.view = "archive"; state.note = "حُفظ «" + rec.file + "» في الهاتف.";
    state.busy = ""; render();
    if (state.settings.clientId && navigator.onLine) syncAll(false);
  } catch (e) { state.busy = ""; state.error = "لم يُحفظ الملف. قد تكون مساحة الهاتف ممتلئة."; render(); }
}

/* ---------- Google Drive ---------- */
function loadGis() {
  return new Promise((res, rej) => {
    if (self.google && google.accounts && google.accounts.oauth2) return res();
    const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client";
    s.onload = () => res(); s.onerror = () => rej(new Error("gis")); document.head.append(s);
  });
}
async function getToken(interactive) {
  if (state.token && Date.now() < state.tokenExp - 60000) return state.token;
  await loadGis();
  return new Promise((res, rej) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: state.settings.clientId, scope: "https://www.googleapis.com/auth/drive.file",
      callback: (r) => { if (r && r.access_token) { state.token = r.access_token; state.tokenExp = Date.now() + (r.expires_in || 3000) * 1000; res(r.access_token); } else rej(new Error("denied")); },
      error_callback: () => rej(new Error("denied"))
    });
    client.requestAccessToken({ prompt: interactive ? "" : "none" });
  });
}
async function gfetch(url, opt) {
  const r = await fetch(url, Object.assign({}, opt, { headers: Object.assign({ Authorization: "Bearer " + state.token }, (opt || {}).headers) }));
  if (!r.ok) throw new Error("drive " + r.status);
  return r.json();
}
async function ensureFolder(name) {
  const ids = state.settings.folderIds || {};
  if (ids[name]) {
    try { const f = await gfetch("https://www.googleapis.com/drive/v3/files/" + ids[name] + "?fields=id,trashed"); if (!f.trashed) return f.id; } catch (e) {}
  }
  const q = "name='" + name.replace(/'/g, "\\'") + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
  const found = await gfetch("https://www.googleapis.com/drive/v3/files?fields=files(id)&q=" + encodeURIComponent(q));
  let id = found.files && found.files[0] && found.files[0].id;
  if (!id) id = (await gfetch("https://www.googleapis.com/drive/v3/files?fields=id", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }) })).id;
  state.settings.folderIds = Object.assign({}, ids, { [name]: id }); saveSettings();
  return id;
}
async function uploadOne(rec) {
  const folderId = await ensureFolder(rec.folder);
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ name: rec.file, parents: [folderId] })], { type: "application/json" }));
  form.append("file", rec.pdf, rec.file);
  const out = await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id", { method: "POST", body: form });
  rec.synced = true; rec.driveId = out.id; await putRecord(rec);
}
async function syncAll(interactive) {
  const pending = state.records.filter((r) => !r.synced);
  if (!pending.length || !state.settings.clientId || state.busy) return;
  state.busy = "جارٍ الرفع إلى Google Drive…"; state.error = ""; render();
  try {
    await getToken(interactive);
    for (const r of pending) await uploadOne(r);
    state.note = "رُفعت " + pending.length + " ملفات إلى Drive.";
  } catch (e) {
    if (interactive) state.error = e.message === "denied" ? "لم يُمنح الإذن بالوصول إلى Drive." : "تعذّر الرفع إلى Drive. تحقق من الاتصال ومن معرّف العميل في الإعدادات.";
  } finally { state.busy = ""; await loadRecords(); render(); }
}
async function shareRecord(rec) {
  const file = new File([rec.pdf], rec.file, { type: "application/pdf" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: rec.file }); } catch (e) {}
  } else downloadRecord(rec);
}
function downloadRecord(rec) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(rec.pdf); a.download = rec.file;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- views ---------- */
function go(v) { state.view = v; state.error = ""; if (v !== "archive") state.note = ""; render(); }
function topBar(title, back) {
  return h("header", { class: "bar" }, back ? h("button", { class: "btn text", type: "button", onclick: () => go("home"), "aria-label": "رجوع" }, "›") : null,
    h("h1", null, title), h("span", { class: "sq" }, "SQ"));
}
function recRow(r) {
  return h("button", { class: "rec", type: "button", onclick: () => { state.open = r.id; go("detail"); } },
    r.thumb ? h("img", { class: "thumb", src: r.thumb, alt: "" }) : h("span", { class: "thumb" }),
    h("span", { class: "grow" }, h("strong", null, r.name), h("br"), h("span", { class: "muted" }, [r.issuer, r.date].filter(Boolean).join(" · ")), h("br"),
      h("span", { class: "sync " + (r.synced ? "ok" : "wait") }, r.synced ? "في Drive" : "بانتظار الرفع")),
    h("span", { class: "tag" }, r.kind));
}
function consentView() {
  const pick = (v) => { state.settings.consent = v; state.settings.gemini = v === "yes"; saveSettings(); go(v === "yes" && !state.settings.geminiKey ? "settings" : "home"); };
  return [topBar("الجودة الذكية"), h("main", null,
    h("h2", { style: "font-size:1.4rem" }, "هل تسمح للتطبيق بالاستعانة بـ Gemini؟"),
    h("p", { style: "margin:0" }, "يقرأ Gemini صورة الكتاب ويقترح اسمه ونوعه، فتكتفي أنت بالتصوير."),
    h("div", { class: "card" }, h("ul", { class: "plain" },
      h("li", null, h("strong", null, "ما يُرسل: "), "صورة الكتاب الذي تصوّره، وقت الفرز فقط."),
      h("li", null, h("strong", null, "ما لا يُرسل: "), "بقية ملفاتك في Drive وصور هاتفك."),
      h("li", null, h("strong", null, "بلا إنترنت: "), "يفرز التطبيق على الهاتف ولا يرسل شيئاً."),
      h("li", null, h("strong", null, "التراجع: "), "توقف Gemini متى شئت من الإعدادات."))),
    h("div", { style: "margin-top:auto;display:flex;flex-direction:column;gap:8px" },
      h("button", { class: "btn primary", type: "button", onclick: () => pick("yes") }, "أسمح باستخدام Gemini"),
      h("button", { class: "btn", type: "button", onclick: () => pick("no") }, "ليس الآن، افرز على الهاتف فقط")))];
}
function homeView() {
  const off = !!state.busy;
  const mk = (id, cap) => h("input", { type: "file", id, class: "vh", accept: "image/*", capture: cap, disabled: off,
    onchange: (e) => { const f = e.target.files[0]; e.target.value = ""; onFile(f); } });
  const pending = state.records.filter((r) => !r.synced).length;
  return [topBar("الجودة الذكية"), h("main", null,
    h("div", { class: "card row" }, h("div", { class: "grow" }, h("strong", null, folderName()), h("br"),
      h("span", { class: "muted" }, state.settings.clientId ? "يُرفع إلى Google Drive الخاص بك" : "يُحفظ في الهاتف. اربط Drive من الإعدادات")),
      h("span", { class: "tag" }, state.online ? "متصل" : "بلا إنترنت")),
    mk("cam", "environment"), mk("pick", null),
    h("label", { class: "shoot", for: "cam", "aria-disabled": String(off) }, h("strong", null, "التقط صورة الكتاب"), h("span", null, "يُسمّى بموضوعه ويُحفظ في المجلد تلقائياً")),
    h("label", { class: "btn", for: "pick" }, "اختر صورة من المعرض"),
    state.busy ? h("div", { class: "card row", role: "status" }, h("span", { class: "spin" }), state.busy) : null,
    state.error ? h("div", { class: "err", role: "alert" }, state.error) : null,
    pending && state.settings.clientId ? h("button", { class: "btn", type: "button", disabled: off, onclick: () => syncAll(true) }, "ارفع " + pending + " ملفات منتظرة إلى Drive") : null,
    state.records.length ? h("h2", null, "آخر ما حُفظ") : null,
    state.records.slice(0, 3).map(recRow))];
}
function reviewView() {
  const d = state.draft;
  const nameInput = h("input", { id: "fname", type: "text", value: d.name, oninput: (e) => { d.name = e.target.value; document.getElementById("fpath").textContent = folderName(d.date) + " / " + fileName(d); } });
  return [topBar("مراجعة قبل الحفظ", true), h("main", null,
    h("div", { class: "preview" }, h("img", { src: d.jpeg, alt: "صورة الكتاب الملتقطة" })),
    state.note ? h("div", { class: "banner" }, state.note) : null,
    h("label", { class: "f", for: "fname" }, d.by === "gemini" ? "اسم الملف، اقترحه Gemini" : "اسم الملف، استخرجه التطبيق على الهاتف بلا إنترنت", nameInput),
    h("div", null, h("div", { class: "muted" }, "نوع النشاط"), h("div", { class: "chips" }, C.KINDS.map((k) =>
      h("button", { class: "chip", type: "button", "aria-pressed": String(d.kind === k), onclick: () => { d.kind = k; if (k !== "أخرى") d.name = k; render(); } }, k)))),
    h("div", { class: "two" },
      h("label", { class: "f", for: "fdate" }, "التاريخ", h("input", { id: "fdate", type: "date", value: d.date, onchange: (e) => { d.date = e.target.value || today(); render(); } })),
      h("label", { class: "f", for: "fnum" }, "العدد", h("input", { id: "fnum", type: "text", value: d.number, oninput: (e) => { d.number = e.target.value; } }))),
    h("div", { class: "card" }, h("div", { class: "muted" }, "يُحفظ باسم"), h("strong", { id: "fpath" }, folderName(d.date) + " / " + fileName(d))),
    state.busy ? h("div", { class: "card row", role: "status" }, h("span", { class: "spin" }), state.busy) : null,
    state.error ? h("div", { class: "err", role: "alert" }, state.error) : null,
    h("button", { class: "btn primary", type: "button", disabled: !!state.busy, onclick: saveDraft }, "احفظ"),
    h("button", { class: "btn text", type: "button", onclick: () => { state.draft = null; go("home"); } }, "أعد التصوير"))];
}
function archiveView() {
  const q = state.q.trim();
  const rows = state.records.filter((r) => (!state.filter || r.kind === state.filter) && (!q || [r.name, r.issuer, r.number, r.date].some((v) => v && String(v).includes(q))));
  const pending = state.records.filter((r) => !r.synced).length;
  return [topBar("الأرشيف"), h("main", null,
    h("input", { id: "q", type: "text", class: "btn", style: "font-weight:400;text-align:start;justify-content:flex-start", placeholder: "ابحث بالموضوع أو الجهة أو العدد", "aria-label": "بحث في الأرشيف", value: state.q,
      oninput: (e) => { state.q = e.target.value; render(); } }),
    h("div", { class: "chips" }, [""].concat(C.KINDS).map((k) => h("button", { class: "chip", type: "button", "aria-pressed": String(state.filter === k), onclick: () => { state.filter = k; render(); } }, k || "الكل"))),
    state.note ? h("div", { class: "banner" }, state.note) : null,
    state.error ? h("div", { class: "err", role: "alert" }, state.error) : null,
    state.busy ? h("div", { class: "card row", role: "status" }, h("span", { class: "spin" }), state.busy) : null,
    pending && state.settings.clientId ? h("button", { class: "btn", type: "button", disabled: !!state.busy, onclick: () => syncAll(true) }, "ارفع " + pending + " ملفات منتظرة إلى Drive") : null,
    h("div", { class: "muted" }, rows.length + " ملفات"),
    rows.length ? rows.map(recRow) : h("div", { class: "card muted" }, "لا توجد ملفات بعد. التقط صورة كتاب من الرئيسية."))];
}
function detailView() {
  const r = state.records.find((x) => x.id === state.open); if (!r) { state.view = "archive"; return archiveView(); }
  let armed = false;
  const del = h("button", { class: "btn danger", type: "button", onclick: async () => {
    if (!armed) { armed = true; del.textContent = "اضغط مرة ثانية لتأكيد الحذف من الهاتف"; return; }
    await delRecord(r.id); await loadRecords(); go("archive"); } }, "احذف من الهاتف");
  return [topBar(r.name, true), h("main", null,
    h("div", { class: "card" }, h("strong", null, r.folder + " / " + r.file), h("br"),
      h("span", { class: "muted" }, [r.kind, r.issuer, r.number && "العدد " + r.number, r.date].filter(Boolean).join(" · ")), h("br"),
      h("span", { class: "sync " + (r.synced ? "ok" : "wait") }, r.synced ? "مرفوع إلى Drive" : "محفوظ في الهاتف بانتظار الرفع")),
    h("button", { class: "btn primary", type: "button", onclick: () => shareRecord(r) }, "شارك أو احفظ في Drive"),
    h("button", { class: "btn", type: "button", onclick: () => downloadRecord(r) }, "نزّل الملف"),
    h("button", { class: "btn text", type: "button", onclick: () => go("archive") }, "رجوع إلى الأرشيف"), del)];
}
function settingsView() {
  const s = state.settings;
  const set = (k, v) => { s[k] = v; saveSettings(); };
  const text = (id, label, key, attrs) => h("label", { class: "f", for: id }, label, h("input", Object.assign({ id, type: "text", value: s[key], dir: "ltr",
    onchange: (e) => { set(key, e.target.value.trim()); render(); } }, attrs || {})));
  return [topBar("الإعدادات"), h("main", null,
    h("section", { class: "card", style: "display:flex;flex-direction:column;gap:8px" }, h("h2", null, "الفرز الذكي"),
      h("label", { class: "sw", for: "gem" }, h("input", { id: "gem", type: "checkbox", checked: s.gemini, onchange: (e) => { set("gemini", e.target.checked); set("consent", e.target.checked ? "yes" : "no"); render(); } }), "استعن بـ Gemini عند توفر الإنترنت"),
      s.gemini ? text("gkey", "مفتاح Gemini الخاص بك (يبقى في هذا الهاتف فقط)", "geminiKey", { type: "password", autocomplete: "off" }) : null,
      s.gemini ? text("gmodel", "اسم النموذج", "geminiModel") : null,
      h("div", { class: "muted" }, s.gemini ? (s.geminiKey ? "تُرسل صورة الكتاب إلى Gemini لقراءته وتسميته." : "أدخل المفتاح ليعمل Gemini. من دونه يفرز التطبيق على الهاتف.") : "Gemini متوقف. يجري الفرز على الهاتف بلا إنترنت.")),
    h("section", { class: "card", style: "display:flex;flex-direction:column;gap:8px" }, h("h2", null, "Google Drive"),
      text("cid", "معرّف عميل Google (OAuth Client ID)", "clientId"),
      h("div", { class: "muted" }, s.clientId ? "يُرفع كل ملف إلى مجلده في Drive عند توفر الإنترنت." : "من دون المعرّف تبقى الملفات في الهاتف، وتستطيع مشاركتها إلى Drive يدوياً من الأرشيف."),
      s.clientId ? h("button", { class: "btn", type: "button", onclick: () => syncAll(true) }, "سجّل الدخول وارفع الملفات المنتظرة") : null),
    h("section", { class: "card", style: "display:flex;flex-direction:column;gap:8px" }, h("h2", null, "المجلد والتسمية"),
      h("label", { class: "f", for: "fbase" }, "اسم المجلد", h("input", { id: "fbase", type: "text", value: s.folderBase, onchange: (e) => { set("folderBase", C.safeName(e.target.value)); render(); } })),
      h("label", { class: "sw", for: "yr" }, h("input", { id: "yr", type: "checkbox", checked: s.yearly, onchange: (e) => { set("yearly", e.target.checked); render(); } }), "أنشئ مجلداً جديداً لكل سنة تلقائياً"),
      h("label", { class: "f", for: "nm" }, "تسمية الملف", h("select", { id: "nm", value: s.naming, onchange: (e) => { set("naming", e.target.value); render(); } },
        h("option", { value: "subject-date" }, "الموضوع والتاريخ"), h("option", { value: "subject" }, "الموضوع فقط"))),
      h("div", { class: "muted" }, "مثال: " + folderName() + " / " + fileName({ name: "شكر وتقدير", date: today() }))),
    state.error ? h("div", { class: "err", role: "alert" }, state.error) : null,
    state.busy ? h("div", { class: "card row", role: "status" }, h("span", { class: "spin" }), state.busy) : null)];
}
function tabs() {
  const t = [["home", "الرئيسية"], ["archive", "الأرشيف"], ["settings", "الإعدادات"]];
  return h("nav", { class: "tabs", "aria-label": "التنقل الرئيسي" }, t.map(([k, l]) => h("button", { type: "button", "aria-current": state.view === k ? "page" : null, onclick: () => go(k) }, l)));
}
function render() {
  const app = document.getElementById("app");
  const act = document.activeElement; const fid = act && app.contains(act) ? act.id : ""; const pos = fid && act.selectionStart;
  let v = state.view;
  if (!state.settings.consent) v = "consent";
  if (v === "review" && !state.draft) v = state.view = "home";
  const body = v === "consent" ? consentView() : v === "review" ? reviewView() : v === "archive" ? archiveView() : v === "detail" ? detailView() : v === "settings" ? settingsView() : homeView();
  app.replaceChildren(...body, ["home", "archive", "settings"].includes(v) ? tabs() : "");
  if (fid) { const el = document.getElementById(fid); if (el) { el.focus(); try { if (pos != null) el.setSelectionRange(pos, pos); } catch (e) {} } }
}
addEventListener("online", () => { state.online = true; render(); if (state.settings.clientId) syncAll(false); });
addEventListener("offline", () => { state.online = false; render(); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
loadRecords().catch(() => {}).then(render);
