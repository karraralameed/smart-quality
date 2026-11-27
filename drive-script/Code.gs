/**
 * الجودة الذكية SQ — نسخة Google Drive
 * صوّر الكتاب بتطبيق Drive واحفظه في مجلد «وارد SQ».
 * السكربت يقرأه، يسمّيه بموضوعه، وينقله إلى «نشاطات سنة ٢٠٢٦».
 * شغّل الدالة setup مرة واحدة فقط.
 */
var CONFIG = {
  inbox: 'وارد SQ',            // المجلد الذي تحفظ فيه الصور الممسوحة
  folderBase: 'نشاطات سنة',    // اسم مجلد الحفظ، تُضاف إليه السنة
  review: 'يحتاج مراجعة',       // مجلد فرعي لما تعذّرت قراءته
  everyMinutes: 5,
  addDate: true                 // اسم الملف: الموضوع + التاريخ
};

var KINDS = [
  { kind: 'شكر وتقدير', keys: ['شكر وتقدير', 'شكر و تقدير', 'كتاب شكر', 'شكرنا وتقديرنا', 'نشكر', 'تثمين جهود'] },
  { kind: 'مشاركة بمؤتمر', keys: ['مؤتمر'] },
  { kind: 'ورشة أو ندوة', keys: ['ورشة', 'ندوة', 'حلقة نقاشية', 'دورة تدريبية', 'محاضرة'] },
  { kind: 'لجنة', keys: ['لجنة', 'لجان', 'تشكيل'] },
  { kind: 'أمر إداري', keys: ['أمر إداري', 'أمر جامعي', 'أمر وزاري'] }
];

/** شغّلها مرة واحدة: تنشئ مجلد الوارد وتفعّل التشغيل التلقائي. */
function setup() {
  var inbox = getOrCreateFolder_(DriveApp.getRootFolder(), CONFIG.inbox);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processInbox') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(CONFIG.everyMinutes).create();
  Logger.log('جاهز. مجلد الوارد: ' + inbox.getUrl());
}

/** توقف التشغيل التلقائي. */
function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

/** تعمل تلقائياً كل بضع دقائق. */
function processInbox() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var inbox = getOrCreateFolder_(DriveApp.getRootFolder(), CONFIG.inbox);
    var files = inbox.getFiles();
    var started = Date.now();
    while (files.hasNext() && Date.now() - started < 4 * 60 * 1000) {
      var file = files.next();
      var mime = file.getMimeType();
      if (mime.indexOf('image/') !== 0 && mime !== 'application/pdf') continue;
      try {
        handleFile_(file, inbox);
      } catch (e) {
        Logger.log('تعذّرت معالجة ' + file.getName() + ': ' + e);
        file.moveTo(getOrCreateFolder_(inbox, CONFIG.review));
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function handleFile_(file, inbox) {
  var text = ocr_(file);
  var info = classify_(text);
  var date = info.date || Utilities.formatDate(file.getDateCreated(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (info.kind === 'أخرى' && !info.subject) {
    file.setDescription(text.slice(0, 1000));
    file.moveTo(getOrCreateFolder_(inbox, CONFIG.review));
    return;
  }
  var target = getOrCreateFolder_(DriveApp.getRootFolder(), CONFIG.folderBase + ' ' + arabicDigits_(date.slice(0, 4)));
  var ext = (file.getName().match(/\.[A-Za-z0-9]{2,5}$/) || [file.getMimeType() === 'application/pdf' ? '.pdf' : '.jpg'])[0];
  var base = safeName_(info.name) + (CONFIG.addDate ? ' ' + date : '');
  file.setName(uniqueName_(target, base, ext));
  file.setDescription(['النوع: ' + info.kind, info.number ? 'العدد: ' + info.number : '', 'التاريخ: ' + date].filter(String).join(' | '));
  file.moveTo(target);
}

/** يحوّل الصورة أو PDF إلى مستند مؤقت بقراءة عربية ثم يحذفه. */
function ocr_(file) {
  var doc;
  try {
    doc = Drive.Files.copy({ name: 'sq-ocr-tmp', mimeType: 'application/vnd.google-apps.document' }, file.getId(), { ocrLanguage: 'ar' });
  } catch (e) {
    doc = Drive.Files.copy({ title: 'sq-ocr-tmp' }, file.getId(), { ocr: true, ocrLanguage: 'ar', convert: true });
  }
  try {
    return DocumentApp.openById(doc.id).getBody().getText();
  } finally {
    DriveApp.getFileById(doc.id).setTrashed(true);
  }
}

function classify_(text) {
  var subj = subjectLine_(text);
  var kind = matchKind_(subj);
  if (!kind) kind = matchKind_(text);
  var name = kind || subj || '';
  if (subj && subj.length <= 40 && (kind === 'لجنة' || kind === 'ورشة أو ندوة' || kind === 'أمر إداري' || !kind)) name = subj;
  return { kind: kind || 'أخرى', name: name || 'كتاب', subject: subj, date: findDate_(text), number: findNumber_(text) };
}

function digits_(s) {
  return String(s).replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
                  .replace(/[۰-۹]/g, function (d) { return '۰۱۲۳۴۵۶۷۸۹'.indexOf(d); });
}
function arabicDigits_(s) { return String(s).replace(/\d/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.charAt(d); }); }
function norm_(s) {
  return digits_(s).replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
}
function subjectLine_(text) {
  var lines = String(text).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*(?:م\s*[\/\\:]|الموضوع\s*[\/\\:])\s*(.+)$/);
    if (m && m[1].trim().length > 1) return m[1].trim().replace(/[.،؛:\-–_\s]+$/, '');
  }
  return '';
}
function matchKind_(s) {
  var n = norm_(s);
  for (var i = 0; i < KINDS.length; i++)
    for (var j = 0; j < KINDS[i].keys.length; j++)
      if (n.indexOf(norm_(KINDS[i].keys[j])) >= 0) return KINDS[i].kind;
  return '';
}
function findDate_(text) {
  var t = digits_(text), m;
  if ((m = t.match(/(20\d{2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{1,2})/))) return iso_(m[1], m[2], m[3]);
  if ((m = t.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(20\d{2})/))) return iso_(m[3], m[2], m[1]);
  return '';
}
function iso_(y, mo, d) {
  mo = +mo; d = +d;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return y + '-' + (mo < 10 ? '0' : '') + mo + '-' + (d < 10 ? '0' : '') + d;
}
function findNumber_(text) {
  var m = digits_(text).match(/العدد\s*[:\/]?\s*([^\s][^\n]{0,24}?)(?:\s{2,}|\n|التاريخ|$)/);
  return m ? m[1].trim() : '';
}
function safeName_(s) {
  return String(s).replace(/[\\\/:*?"<>|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'كتاب';
}
function uniqueName_(folder, base, ext) {
  var name = base + ext, n = 2;
  while (folder.getFilesByName(name).hasNext()) name = base + ' (' + (n++) + ')' + ext;
  return name;
}
function getOrCreateFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
