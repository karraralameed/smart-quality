/* Offline subject classification for Iraqi official letters. Pure functions, no DOM. */
(function (root) {
  "use strict";
  var KINDS = [
    { kind: "شكر وتقدير", keys: ["شكر وتقدير", "شكر و تقدير", "كتاب شكر", "شكرنا وتقديرنا", "نشكر", "تثمين جهود"] },
    { kind: "مشاركة بمؤتمر", keys: ["مؤتمر"] },
    { kind: "ورشة أو ندوة", keys: ["ورشة", "ندوة", "حلقة نقاشية", "دورة تدريبية", "محاضرة"] },
    { kind: "لجنة", keys: ["لجنة", "لجان", "تشكيل"] },
    { kind: "أمر إداري", keys: ["أمر إداري", "أمر جامعي", "أمر وزاري"] }
  ];
  var ALL = KINDS.map(function (k) { return k.kind; }).concat(["أخرى"]);

  function digits(s) {
    return String(s).replace(/[٠-٩]/g, function (d) { return "٠١٢٣٤٥٦٧٨٩".indexOf(d); })
                    .replace(/[۰-۹]/g, function (d) { return "۰۱۲۳۴۵۶۷۸۹".indexOf(d); });
  }
  function norm(s) {
    return digits(s).replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
  }
  function subjectLine(text) {
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^\s*(?:م\s*[\/\\:]|الموضوع\s*[\/\\:])\s*(.+)$/);
      if (m && m[1].trim().length > 1) return m[1].trim().replace(/[.،؛:\-–_\s]+$/, "");
    }
    return "";
  }
  function findDate(text) {
    var t = digits(text), m;
    if ((m = t.match(/(20\d{2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})/))) return iso(m[1], m[2], m[3]);
    if ((m = t.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(20\d{2})/))) return iso(m[3], m[2], m[1]);
    return "";
  }
  function iso(y, mo, d) {
    mo = +mo; d = +d;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
    return y + "-" + (mo < 10 ? "0" : "") + mo + "-" + (d < 10 ? "0" : "") + d;
  }
  function findNumber(text) {
    var m = digits(text).match(/العدد\s*[:\/]?\s*([^\s][^\n]{0,24}?)(?:\s{2,}|\n|التاريخ|$)/);
    return m ? m[1].trim() : "";
  }
  function matchKind(s) {
    var n = norm(s);
    for (var i = 0; i < KINDS.length; i++)
      for (var j = 0; j < KINDS[i].keys.length; j++)
        if (n.indexOf(norm(KINDS[i].keys[j])) >= 0) return KINDS[i].kind;
    return "";
  }
  function classify(text) {
    var subj = subjectLine(text);
    var kind = matchKind(subj), from = "subject";
    if (!kind) { kind = matchKind(text); from = kind ? "body" : "none"; }
    var name = kind || subj || "";
    if (subj && subj.length <= 40 && (kind === "لجنة" || kind === "ورشة أو ندوة" || kind === "أمر إداري" || !kind)) name = subj;
    return {
      kind: kind || "أخرى", name: name || "كتاب", subject: subj,
      date: findDate(text), number: findNumber(text),
      confidence: from === "subject" ? 0.85 : from === "body" ? 0.6 : 0.2
    };
  }
  function safeName(s) {
    return String(s).replace(/[\\\/:*?"<>|\n\r\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "كتاب";
  }
  var api = { KINDS: ALL, classify: classify, norm: norm, digits: digits, safeName: safeName, findDate: findDate };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.SQClassify = api;
})(typeof self !== "undefined" ? self : this);
