"use strict";

/* ═══════════════════════════════════════════════════════════════════════════
   Comparative Editor — Obsidian Plugin (CommonJS bundle, zero external dependencies)
   - Language-agnostic (Latin & non-Latin: English↔French, English↔Arabic, etc.)
   - Chapter folder convention:
       • base.md      → always the BASE text
       • original.md  → always the ORIGINAL source reference card (optional)
       • *.md / *.txt → all other files are aggregated automatically as variants
   - Automatically creates & live-saves <chapter>.lexreview in that folder
   - Automatically creates & live-syncs <chapter>_FINAL.md in that folder
   - First open seeds _FINAL.md from BASE; later opens load existing _FINAL.md
     instead of overwriting it with BASE (so manual edits to the note survive)
   ═══════════════════════════════════════════════════════════════════════════ */

const obsidian = require("obsidian");
const { Plugin, TextFileView, Modal, PluginSettingTab, Setting, Notice, TFolder, TFile, normalizePath } = obsidian;

const VIEW_TYPE = "lex-review-view";
const BASE = "BASE";
const ORIGINAL = "ORIGINAL";
const PRESET_COLOR = {
  BASE: "#64748b",
  OPUS: "#6366f1",
  DEEPL: "#0f766e",
  SOL: "#0d9488",
  LUNA: "#7c3aed",
  GEMINI: "#c2410c",
  DEEPSEEK: "#2563eb",
  QWEN: "#db2777",
  GPT: "#16a34a",
  CHATGPT: "#16a34a",
  CLAUDE: "#d97706",
  SONNET: "#d97706",
  GROK: "#4f46e5",
  KIMI: "#0891b2",
  MISTRAL: "#ea580c",
  LLAMA: "#0284c7"
};
const PALETTE = ["#2563eb", "#db2777", "#0d9488", "#d97706", "#7c3aed", "#c2410c", "#16a34a", "#0891b2", "#4f46e5", "#dc2626", "#65a30d", "#0284c7"];
function modelColor(m) {
  const u = String(m || "").toUpperCase();
  if (PRESET_COLOR[u]) return PRESET_COLOR[u];
  let h = 0;
  for (let i = 0; i < u.length; i++) h = ((h * 31) + u.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
function modelsFromDocs(docs) {
  const keys = Object.keys(docs || {}).filter(k => k !== BASE && k !== ORIGINAL && k !== "SOURCE" && docs[k] && String(docs[k]).trim());
  return keys.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}
function extractVariantName(filename, folderName) {
  let stem = String(filename || "").replace(/\.(md|txt|markdown)$/i, "").trim();
  if (folderName) {
    const escF = folderName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const strippedFolder = stem
      .replace(new RegExp("^" + escF + "[_\-\s.]+", "i"), "")
      .replace(new RegExp("[_\-\s.]+" + escF + "$", "i"), "")
      .trim();
    if (strippedFolder) stem = strippedFolder;
  }
  const strippedNum = stem.replace(/^(?:part[_\-\s]*\d+[_\-\s]*e?\d*|ch(?:apter)?[_\-\s]*\d+|\d+[_\-]\d+|\d+)[_\-\s.]+/i, "").trim();
  if (strippedNum) stem = strippedNum;
  stem = stem.replace(/^[_\-\s.]+|[_\-\s.]+$/g, "");
  return (stem || filename.replace(/\.[^.]+$/, "")).toUpperCase().slice(0, 28);
}

/* Backwards compatibility for older .lexreview files that stored OPUS as base & SOURCE as original */
function normalizeProjectData(o) {
  if (!o || !o.docs) return o;
  const docs = Object.assign({}, o.docs);
  let migratedOpus = false;
  if (!docs.BASE && docs.OPUS) {
    docs.BASE = docs.OPUS;
    delete docs.OPUS;
    migratedOpus = true;
  }
  if (!docs.ORIGINAL && docs.SOURCE) {
    docs.ORIGINAL = docs.SOURCE;
    delete docs.SOURCE;
  }
  const choice = Object.assign({}, o.choice || {});
  if (migratedOpus || !docs.OPUS) {
    Object.keys(choice).forEach(k => {
      if (choice[k] === "OPUS") choice[k] = BASE;
    });
  }
  o.docs = docs;
  o.choice = choice;
  return o;
}

const DEFAULT_SETTINGS = {
  uiLang: "en",
  theme: "light",
  defaultWordDiffs: true,
  finalSuffix: "_FINAL.md",
  autoSyncFinalMd: true,
  /* ── audio dock (ported from Audio Transcript Review) ── */
  audioFileName: "",        // "" = auto-detect the audio file in the chapter folder
  audioSkipSeconds: 5,      // step for « » buttons and ← → keys
  audioSpeed: 1,            // default playback rate
  audioDockOpen: true,      // start with the waveform shown
  audioBigWave: false,      // taller waveform
  audioLoop: false,
  audioPaneSync: true,      // play when switching to audio, pause when switching to the editor
  audioMarks: true,         // allow per-unit timestamp bookmarks
  docEditLayout: false,     // false = unit editor + Final preview; true = edit in the Final pane
  cardZoom: {}              // per-card text scale, e.g. { ORIGINAL: 1.3, LUNA: 1 }
};

/* ───────── Audio helpers (waveform dock) ───────── */
const AUDIO_EXT = ["mp3", "wav", "m4a", "m4b", "ogg", "oga", "flac", "aac", "opus", "webm", "mp4", "aiff", "aif", "wma", "m4v"];
function fuEditableValue() {
  try {
    const probe = document.createElement("div");
    probe.contentEditable = "plaintext-only";
    return probe.contentEditable === "plaintext-only" ? "plaintext-only" : "true";
  } catch (e) { return "true"; }
}
function isTypingTarget(t) {
  if (!t) return false;
  const tag = (t.tagName || "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
  if (t.isContentEditable) return true;
  if (t.closest) {
    const sp = t.closest(".lr-fu");
    if (sp && sp.isContentEditable) return true;
  }
  return false;
}
function caretAtEdges(sp) {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sp) return { start: false, end: false };
  const r = sel.getRangeAt(0);
  try {
    const pre = document.createRange();
    pre.selectNodeContents(sp);
    pre.setEnd(r.startContainer, r.startOffset);
    const post = document.createRange();
    post.selectNodeContents(sp);
    post.setStart(r.endContainer, r.endOffset);
    const collapsed = !!r.collapsed;
    return { start: collapsed && pre.toString().length === 0, end: collapsed && post.toString().length === 0 };
  } catch (e) { return { start: false, end: false }; }
}
const lrClamp = (v, a, b) => Math.max(a, Math.min(b, v));
function lrFmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60), d = Math.floor((sec * 10) % 10);
  return m + ":" + String(s).padStart(2, "0") + "." + d;
}
function lrFmtTimeFull(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

/* ───────── Bilingual UI Dictionary (Arabic + English) ───────── */
const I18N = {
  ar: {
    langToggle: "EN",
    themeToDark: "☾",
    themeToLight: "☀",
    themeTitle: "تبديل المظهر الفاتح / الداكن",
    prevArrow: "→",
    nextArrow: "←",
    prevUnit: "الوحدة السابقة",
    nextUnit: "الوحدة التالية",
    finalDoc: "النص النهائي",
    openFinalNote: "فتح ملف _FINAL.md",
    resyncSources: "إعادة قراءة المصادر",
    changeLog: "سجل التعديلات",
    helpBtn: "مساعدة",
    resetBtn: "تصفير",
    tabCompare: "المقارنة",
    tabEditor: "المحرر",
    editorLab: "المحرر",
    undoBtn: "↩ رجوع",
    undoTitle: "رجوع (Ctrl+Z)",
    prevUBtn: "السابق",
    prevUTitle: "الوحدة السابقة دون تغيير حالتها",
    pendingNextBtn: "غير مؤكد · التالي",
    pendingNextTitle: "وضع علامة «قيد الانتظار» والانتقال إلى التالي (Ctrl+Shift+Enter)",
    confirmNextBtn: "✓ تأكيد والتالي",
    confirmNextTitle: "تأكيد هذه الوحدة والانتقال إلى التالي (Ctrl+Enter)",
    nextUBtn: "التالي ←",
    nextUTitle: "الوحدة التالية (Ctrl+Enter)",
    confirmedBadge: "مؤكدة ✓",
    pendingBadge: "قيد الانتظار ◐",
    pendingJump: n => "المعلّقة (" + n + ") ⤵",
    pendingJumpTip: "الانتقال إلى أول وحدة معلّقة",
    markedPendingToast: "عُلّمت «قيد الانتظار» — يمكنك العودة إليها من زر «المعلّقة» أو من البطاقة الصفراء",
    confirmedToast: "أُكّدت الوحدة ✓",
    allConfirmedToast: "اكتملت المراجعة — كل الوحدات مؤكدة ✓",
    pendingRemainToast: n => "انتهيت من آخر وحدة — تبقّى " + n + " وحدة معلّقة، أعدك إلى أولها",
    noPendingToast: "لا وحدات معلّقة 🎉",
    firstPendingToast: "أول وحدة معلّقة",
    edPlaceholder: "اكتب أو عدّل هنا…",
    charDiff: "مقارنة بالأحرف",
    showDiff: "عرض الفروق",
    clearEdit: "إرجاع إلى الأساس",
    resizeHeight: "اسحب لتغيير ارتفاع المحرر",
    resizeCardTip: "اسحب لتغيير ارتفاع البطاقة (انقر مرتين لإعادة الضبط)",
    cardHeightReset: "أُعيد ارتفاع البطاقات إلى الوضع التلقائي",
    unfoldCardTip: "فتح البطاقة للمعاينة دون تفعيلها في المحرر",
    foldCardTip: "طيّ البطاقة",
    resizeWidth: "اسحب لتغيير العرض",
    copyBtn: "نسخ",
    cardZoomIn: "تكبير النص",
    cardZoomOut: "تصغير النص",
    docClickAdvanceTip: "تخطيط المستند: نقرة يسار على الجملة التالية = تأكيد والتالي · زر الفأرة الأوسط = غير متأكد والتالي",
    expandBtn: "تكبير",
    closeBtn: "إغلاق",
    wordDiffs: "فروق الكلمات",
    allCards: "كل البطاقات",
    showSource: "النص الأصلي",
    sourceCardName: "ORIGINAL · النص الأصلي",
    sourceCardPill: "original.md",
    copiedSource: "نُسخ النص الأصلي",
    cardsInert: "البطاقات للتحديد والنسخ — لا تغيّر المحرر",
    selDiffRep: "استبدال",
    selDiffRepTip: "استبدال النص الأحمر المشطوب المقابل في المحرر بهذا النص الأخضر",
    diffReplacedToast: (oldT, newT) => "استُبدل «" + oldT + "» ← «" + newT + "»",
    diffInsertedToast: newT => "أُدرج «" + newT + "» في موضعه",
    selSwap: "استبدال التحديد في المحرر",
    selIns: "إدراج في النهاية",
    modelName: { BASE: "الأساس (base)", ORIGINAL: "الأصل" },
    paraCountWarn: (m, vp, bp) => m + ": عدد الفقرات مختلف (" + vp + " مقابل " + bp + ") — طُبّقت المطابقة التلقائية.",
    untitledDoc: "مستند بلا عنوان",
    paraHead: p => "الفقرة " + p,
    unitCount: n => n + " وحدة",
    adoptParaFrom: "اعتماد الفقرة من:",
    simTooltip: m => m + " — نسبة التشابه مع الأساس (للعرض فقط)",
    noMatchTip: "لا مقابل مباشر لهذه الوحدة",
    simPill: pct => "تشابه " + pct + "%",
    agreePill: pct => "يوافق الآخرين " + pct + "%",
    copyFullTitle: "نسخ هذه الصياغة كاملة",
    absentNote: "لا مقابل مباشر — دُمج المحتوى في جملة سابقة أو حُذف",
    editedBadge: "محرَّر يدويًا",
    baseOkBadge: "الأساس ✓",
    baseTitleEdited: "نصك المحرَّر — اضغط لتحميله في المحرر",
    baseTitleModel: c => "اعتُمد " + c + " — اضغط للتحميل في المحرر",
    baseTitleBase: "اضغط لتحميل نص الأساس (base.md) في المحرر",
    loadedInEditor: "محمَّل في المحرر",
    statReviewed: (conf, tot, pend, ed, pos) => "✓ مؤكدة " + conf + " / " + tot + " (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · ◐ " + pend + " معلّقة" : "") + (ed ? " · " + ed + " معدَّل" : "") + " · الحالية " + pos,
    progTip: (conf, tot, pend, ed) => "التقدّم = الوحدات المؤكدة: " + conf + " من " + tot + " (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · " + pend + " معلّقة" : "") + (ed ? " · " + ed + " معدَّل" : "") + " — انقر للانتقال في المستند",
    revCount: (p, u, tot) => "الفقرة " + p + " · الوحدة " + u + " من " + tot,
    yourEdit: "تعديلك",
    edLoc: (p, u, idx, tot) => "فقرة " + p + " · وحدة " + u + "  (" + idx + " / " + tot + ")",
    edDirty: "محرَّر — يُحفظ في الخزنة",
    edSaved: "محفوظ",
    loadModel: t => "تحميل " + t,
    loadHint: "← حمّل بديلًا ثم عدّل بحرية",
    loadedKeptUndo: t => "حُمّل نص " + t + " — تعديلك السابق محفوظ في «رجوع»",
    revertAction: "تراجع",
    loadedToast: t => "حُمّل نص " + t + " في المحرر",
    noOlderUndo: "لا رجوع أقدم في هذه الوحدة",
    undoStep: (i, n) => "رجوع (" + i + "/" + n + ")",
    noRedo: "لا إعادة",
    redoToast: "إعادة",
    edStatsHTML: (w, ch, plus, minus, same) =>
      'كلمات <b>' + w + '</b> · حروف <b>' + ch + '</b> · <span class="plus">+' + plus + '</span> <span class="minus">−' + minus + '</span>' +
      ' <span style="color:#b3ada2">مقارنةً بالأساس</span>' + (same ? ' <span style="color:#15803d">· مطابق ✓</span>' : ''),
    diffHdr: charMode => "الأساس (محذوف) ← نصك (مضاف) · " + (charMode ? "بمستوى الأحرف" : "بمستوى الكلمات"),
    atLastUnit: "وصلت إلى آخر وحدة",
    insertedCursor: "أُدرج عند موضع المؤشر",
    replacedSel: "استُبدل التحديد",
    insertedEnd: "أُدرج المحدد في المحرر",
    copiedSel: "نُسخ المحدد",
    adoptedPara: m => "اعتُمد " + m + " لكل وحدة يملكها في هذه الفقرة",
    copiedModel: m => "نُسخ نص " + m,
    restoredBase: "أُعيد النص إلى الأساس (base.md)",
    finalStat: (w, conf, tot, pend, ed) => w + " كلمة · ✓ " + conf + "/" + tot + " مؤكدة (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · ◐ " + pend + " معلّقة" : "") + (ed ? " · " + ed + " معدَّل" : ""),
    copiedFinal: "نُسخ النص النهائي",
    copiedGeneric: "تم النسخ",
    logManual: "تحرير يدوي",
    logKeepBase: "إبقاء الأساس",
    logAdopt: m => "اعتماد " + m,
    logEmpty: "لا تعديلات بعد — النص النهائي مطابق لملف الأساس (base.md).",
    logRow: r => "الفقرة " + r.p + " · وحدة " + r.n + " → " + r.type + "\n  الأساس: " + r.base + "\n  المعتمد: " + r.txt,
    resetConfirm: "إلغاء كل الاعتمادات والتعديلات والعودة إلى نص الأساس (base.md)؟",
    resetDone: "تم التصفير",
    syncIdle: f => "متزامن: " + f + " ✓",
    syncSaving: f => "يحفظ " + f + "…",
    syncManual: "مشروع محفوظ ✓ (اضغط لكتابة _FINAL.md)",
    syncErr: "تعذّر حفظ _FINAL.md",
    importedFinal: "تم تحميل أحدث تعديلاتك من _FINAL.md",
    syncTip: p => "يكتب تلقائيًا في: " + p + " (اضغط لفتح الملاحظة في تبويب جانبي)",
    resyncedToast: "أُعيدت قراءة ملفات المجلد مع الحفاظ على قراراتك وتعديلاتك",
    auShow: "🎧 الصوت",
    auShowTip: "إظهار / إخفاء لوحة الصوت",
    auModeLblOn: "نص + صوت",
    auModeLblOff: "نص فقط",
    auModeShow: "إظهار الصوت — المحرر + الصوت (A)",
    auModeHide: "نص فقط — إخفاء منطقة الصوت بالكامل وإرجاع المساحة للمحرر (A)",
    auModeToastOn: "المحرر + الصوت",
    auModeToastOff: "نص فقط — المساحة كلها للمحرر",
    docModeLblOn: "المستند",
    docModeLblOff: "المحرر",
    docModeShow: "تخطيط المستند — حرّر النص النهائي مباشرة والبطاقات في الجانب الآخر (D)",
    docModeHide: "تخطيط الوحدة — محرر الوحدة فوق معاينة النص النهائي (D)",
    docModeToastOn: "تخطيط المستند — التحرير في لوحة النص النهائي",
    docModeToastOff: "تخطيط الوحدة — المحرر + معاينة النص النهائي",
    auPlay: "تشغيل / إيقاف",
    auPlayTip: "تشغيل أو إيقاف الصوت (Space)",
    auBack: "للخلف",
    auFwd: "للأمام",
    auStepTip: "مسافة القفز",
    auCustom: "مخصص…",
    auLoop: "تكرار",
    auLoopTip: "تكرار الصوت (L)",
    auSpeedTip: "سرعة التشغيل",
    auFitTip: "إظهار الموجة كاملة",
    auZoomInTip: "تكبير الموجة (−)",
    auZoomOutTip: "تصغير الموجة (=)",
    auBigTip: "موجة أطول",
    auCollapseTip: "نص فقط — إخفاء منطقة الصوت (A)",
    auPickTip: "اختيار ملف صوتي آخر من هذا المجلد",
    auNoAudio: "لا يوجد ملف صوتي في هذا المجلد — ضع ملف mp3 / wav / m4a بجانب base.md",
    auPaneSync: "تشغيل/إيقاف عند التبديل",
    auPaneSyncTip: "الانتقال إلى الصوت يشغّله إن كان متوقفًا · الانتقال إلى المحرر يوقفه (Tab)",
    auPaneAudio: "🎧 الصوت",
    auPaneEditor: "✎ المحرر",
    auPaneTip: "تبديل اللوحة النشطة: الصوت ⇄ المحرر (Tab أو `)",
    auAudioActive: "لوحة الصوت نشطة — Space والأسهم للصوت",
    auEditorActive: "لوحة المحرر نشطة — اكتب مباشرة",
    auSwitchedPlaying: "الصوت يعمل",
    auSwitchedPaused: "الصوت متوقف",
    auMarkBtn: "⏱",
    auMarkTip: "ضع علامة زمنية لهذه الوحدة عند الموضع الحالي للصوت (M) — انقر عليها للعودة إلى ذلك الموضع",
    auMarkHasTip: "موضع الصوت المحفوظ لهذه الوحدة — انقر للانتقال إليه، أو Alt+انقر لحذفه",
    auMarkSetToast: t => "علّمت هذه الوحدة عند " + t,
    auMarkClearedToast: "حُذفت العلامة الزمنية",
    auMarkJumpTip: "علامات زمنية",
    auMarksCleared: "حُذفت كل العلامات الزمنية",
    auImport: "استيراد صوت…",
    auImportBtn: "📥 استيراد صوت",
    auImportTip: "انسخ ملفًا صوتيًا من جهازك إلى مجلد هذا الفصل",
    auImporting: "جارٍ نسخ الصوت إلى مجلد الفصل…",
    auImportDone: n => "نُسخ " + n + " إلى مجلد الفصل",
    auImportBadType: "هذا الملف ليس ملفًا صوتيًا — استخدم mp3 أو wav أو m4a أو ogg أو flac أو aac أو opus أو webm.",
    auImportNoFolder: "افتح فصلًا (ملف .lexreview) أولًا — يُنسخ الصوت بجانبه.",
    auImportFail: e => "تعذّر نسخ الصوت: " + e,
    auDropHint: "…أو أفلت ملف صوت هنا",
    auBigFile: n => "ملف صوتي كبير (" + n + " م.ب) — تم تخطي رسم الموجة، وشريط التمرير يعمل. حوّله إلى mp3/m4a للموجة الكاملة.",
    auLoadedToast: n => "حُمّل الصوت: " + n,
    auSpeedToast: v => "سرعة التشغيل " + v + "×",
    helpTitle: "طريقة العمل داخل أوبسيديان",
    helpBody:
      "١) ضع كل فصل في مجلد يحتوي على:\n" +
      "   • base.md — ملف الترجمة الأساسي المعتمد للمراجعة.\n" +
      "   • original.md — النص الأصلي بأي لغة (إنجليزية، فرنسية، عربية…) لعرضه أسفل البطاقات.\n" +
      "   • أي ملفات أخرى (.md / .txt) في المجلد تُجمع تلقائيًا كترجمات بديلة باسمائها (مثل sol.md، deepseek.md، deepl.md…).\n" +
      "٢) انقر بزر الفأرة الأيمن على مجلد الفصل ← «Open Chapter in Comparative Editor»:\n" +
      "   • يُنشئ <chapter>.lexreview ويحفظ كل تعديل تلقائيًا.\n" +
      "   • يُحدّث <chapter>_FINAL.md حيًّا داخل نفس المجلد.\n" +
      "   • أول فتح يكتب _FINAL.md من الأساس. إذا عدّلت _FINAL.md بنفسك لاحقًا، إعادة فتح المحرر تُحمّل تلك التعديلات بدلًا من الكتابة فوقها بالأساس.\n" +
      "   • تخطيطان للتحرير (زر الرأس أو D): محرر الوحدة فوق المعاينة، أو تحرير النص النهائي مباشرة مع بقاء البطاقات تفاعلية.\n" +
      "٣) يعمل مع أي زوج لغوي (لاتيني مثل الإنجليزية↔الفرنسية أو غير لاتيني مثل الإنجليزية↔العربية) مع ضبط اتجاه كل فقرة تلقائيًا.\n" +
      "٤) الاختصارات: j / k للتنقل · 1..9 لتحميل بديل · 0 للعودة إلى الأساس · Ctrl+Z رجوع · Ctrl+Enter تأكيد والتالي · Ctrl+Shift+Enter غير مؤكد والتالي · D تخطيط المستند/الوحدة.\n" +
      "٥) الصوت (استمع أثناء المراجعة):\n" +
      "   • ضع ملف الصوت (mp3 / wav / m4a / ogg / flac…) في المجلد نفسه الذي يحتوي base.md — بجانبه تمامًا. يُكتشف تلقائيًا.\n" +
      "   • لا يوجد صوت؟ اضغط زر 📥 في لوحة الصوت (أو «استيراد صوت…» في الموجة الفارغة) لاختيار ملف من جهازك — يُنسخ إلى مجلد الفصل تلقائيًا. ويمكنك أيضًا إفلات الملف على الموجة.\n" +
      "   • زر الشريط العلوي يبدّل الوضع: «نص + صوت» ⇄ «نص فقط». وضع «نص فقط» يُخفي منطقة الصوت بالكامل (الموجة وشريط التحكم) ويعطي المساحة كلها للمحرر — مفيد على الشاشة الصغيرة أو عند عدم العمل على الصوت. مفتاح A يفعل الشيء نفسه. يستمر التشغيل أثناء الإخفاء، وزر ▶ في رأس المحرر يتحكم به.\n" +
      "   • Space تشغيل/إيقاف · ← → قفز بمقدار الخطوة، ↑ ↓ ±١٠ ثوانٍ (مع Shift = ٥ أضعاف / ±٣٠ ثانية) · Home / End البداية/النهاية · L تكرار · A نص فقط ⇄ محرر + صوت · − / = تكبير/تصغير الموجة.\n" +
      "   • Tab (أو `) للتنقل بين لوحة الصوت ومحرر النص. مع تفعيل «تشغيل/إيقاف عند التبديل» (افتراضيًا)، الانتقال إلى الصوت يشغّله والرجوع إلى المحرر يوقفه — نفس سلوك إضافة الصوت الأصلية.\n" +
      "   • زر M (أو علامة ⏱ في بطاقة الوحدة) يضع علامة زمنية لتلك الوحدة عند موضع الصوت الحالي؛ انقر العلامة لاحقًا للانتقال إلى صوت تلك الجملة. Alt+انقر لحذف العلامة.\n" +
      "   • يظل التشغيل مستمرًا أثناء الكتابة والنقر على البطاقات — استمع وراجع في الوقت نفسه."
  },
  en: {
    langToggle: "ع",
    themeToDark: "☾",
    themeToLight: "☀",
    themeTitle: "Switch between light and dark theme",
    prevArrow: "←",
    nextArrow: "→",
    prevUnit: "Previous unit",
    nextUnit: "Next unit",
    finalDoc: "Final Document",
    openFinalNote: "Open _FINAL.md",
    resyncSources: "Reload Sources",
    changeLog: "Change Log",
    helpBtn: "Help",
    resetBtn: "Reset",
    tabCompare: "Variants",
    tabEditor: "Editor",
    editorLab: "Editor",
    undoBtn: "↩ Undo",
    undoTitle: "Undo (Ctrl+Z)",
    prevUBtn: "Previous",
    prevUTitle: "Previous unit — does not change its status",
    pendingNextBtn: "Not sure · Next",
    pendingNextTitle: "Mark Pending and move to next (Ctrl+Shift+Enter)",
    confirmNextBtn: "✓ Confirm & Next",
    confirmNextTitle: "Confirm this unit and move to next (Ctrl+Enter)",
    nextUBtn: "Next →",
    nextUTitle: "Next unit (Ctrl+Enter)",
    confirmedBadge: "Confirmed ✓",
    pendingBadge: "Pending ◐",
    pendingJump: n => "Pending (" + n + ") ⤵",
    pendingJumpTip: "Jump to the first pending unit",
    markedPendingToast: "Marked Pending — return via the Pending button or the amber card",
    confirmedToast: "Unit confirmed ✓",
    allConfirmedToast: "Review complete — every unit is confirmed ✓",
    pendingRemainToast: n => "Last unit reached — " + n + " pending unit(s) remain; taking you to the first",
    noPendingToast: "No pending units 🎉",
    firstPendingToast: "First pending unit",
    edPlaceholder: "Write or edit here…",
    charDiff: "Character diff",
    showDiff: "Show Diff",
    clearEdit: "Revert to BASE",
    resizeHeight: "Drag to resize editor height",
    resizeCardTip: "Drag to resize card height (double-click to reset)",
    cardHeightReset: "Reset card height to default",
    unfoldCardTip: "Unfold card to peek without making it active in editor",
    foldCardTip: "Fold card",
    resizeWidth: "Drag to resize pane width",
    copyBtn: "Copy",
    cardZoomIn: "Larger text",
    cardZoomOut: "Smaller text",
    docClickAdvanceTip: "Document layout: left-click the next sentence = Confirm & Next · middle-click = Not sure & Next",
    expandBtn: "Expand",
    closeBtn: "Close",
    wordDiffs: "Word diffs",
    allCards: "Expand all cards",
    showSource: "Original",
    sourceCardName: "ORIGINAL",
    sourceCardPill: "original.md",
    copiedSource: "Copied original source text",
    cardsInert: "Cards are read-only for selecting & copying — they never alter the editor",
    selDiffRep: "Replace",
    selDiffRepTip: "Replace the corresponding red strikethrough text in the editor with this green text",
    diffReplacedToast: (oldT, newT) => "Replaced “" + oldT + "” → “" + newT + "”",
    diffInsertedToast: newT => "Inserted “" + newT + "”",
    selSwap: "Replace Selection in Editor",
    selIns: "Insert at End",
    modelName: { BASE: "BASE", ORIGINAL: "Original" },
    paraCountWarn: (m, vp, bp) => m + ": paragraph count differs (" + vp + " vs " + bp + ") — auto-aligned.",
    untitledDoc: "Untitled document",
    paraHead: p => "Paragraph " + p,
    unitCount: n => n + (n === 1 ? " unit" : " units"),
    adoptParaFrom: "Adopt paragraph from:",
    simTooltip: m => m + " — similarity to BASE (display only)",
    noMatchTip: "No direct counterpart for this unit",
    simPill: pct => pct + "% match",
    agreePill: pct => pct + "% agrees",
    copyFullTitle: "Copy this full variant",
    absentNote: "No direct counterpart — merged into an earlier sentence or omitted",
    editedBadge: "Edited",
    baseOkBadge: "BASE ✓",
    baseTitleEdited: "Your edited text — click to load in editor",
    baseTitleModel: c => "Adopted " + c + " — click to load in editor",
    baseTitleBase: "Click to load BASE (base.md) text in editor",
    loadedInEditor: "Loaded in editor",
    statReviewed: (conf, tot, pend, ed, pos) => "✓ Confirmed " + conf + " / " + tot + " (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · ◐ " + pend + " pending" : "") + (ed ? " · " + ed + " edited" : "") + " · at " + pos,
    progTip: (conf, tot, pend, ed) => "Progress = confirmed units: " + conf + " of " + tot + " (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · " + pend + " pending" : "") + (ed ? " · " + ed + " edited" : "") + " — click to jump in the document",
    revCount: (p, u, tot) => "Paragraph " + p + " · Unit " + u + " of " + tot,
    yourEdit: "Your edit",
    edLoc: (p, u, idx, tot) => "Para " + p + " · Unit " + u + "  (" + idx + " / " + tot + ")",
    edDirty: "Edited — synced to vault",
    edSaved: "Saved",
    loadModel: t => "Load " + t,
    loadHint: "← Load a variant, then edit freely",
    loadedKeptUndo: t => "Loaded " + t + " — previous edit kept in Undo",
    revertAction: "Undo",
    loadedToast: t => "Loaded " + t + " into editor",
    noOlderUndo: "Nothing earlier to undo in this unit",
    undoStep: (i, n) => "Undo (" + i + "/" + n + ")",
    noRedo: "Nothing to redo",
    redoToast: "Redo",
    edStatsHTML: (w, ch, plus, minus, same) =>
      'Words <b>' + w + '</b> · Chars <b>' + ch + '</b> · <span class="plus">+' + plus + '</span> <span class="minus">−' + minus + '</span>' +
      ' <span style="color:#b3ada2">vs BASE</span>' + (same ? ' <span style="color:#15803d">· identical ✓</span>' : ''),
    diffHdr: charMode => "BASE (deleted) → Yours (added) · " + (charMode ? "character-level" : "word-level"),
    atLastUnit: "Reached the last unit",
    insertedCursor: "Inserted at cursor",
    replacedSel: "Selection replaced",
    insertedEnd: "Inserted into editor",
    copiedSel: "Selection copied",
    adoptedPara: m => "Adopted " + m + " for every unit it has in this paragraph",
    copiedModel: m => "Copied " + m + " text",
    restoredBase: "Reverted unit to BASE (base.md)",
    finalStat: (w, conf, tot, pend, ed) => w + " words · ✓ " + conf + "/" + tot + " confirmed (" + Math.round(conf / tot * 100) + "%)" + (pend ? " · ◐ " + pend + " pending" : "") + (ed ? " · " + ed + " edited" : ""),
    copiedFinal: "Final document copied",
    copiedGeneric: "Copied",
    logManual: "Manual edit",
    logKeepBase: "Keep BASE",
    logAdopt: m => "Adopt " + m,
    logEmpty: "No changes yet — the final document is identical to BASE (base.md).",
    logRow: r => "Paragraph " + r.p + " · Unit " + r.n + " → " + r.type + "\n  BASE: " + r.base + "\n  Final: " + r.txt,
    resetConfirm: "Clear all decisions and edits and return everything to BASE (base.md)?",
    resetDone: "Reset complete",
    syncIdle: f => "Synced: " + f + " ✓",
    syncSaving: f => "Syncing " + f + "…",
    syncManual: "Project saved ✓ (click to write _FINAL.md)",
    syncErr: "Failed writing _FINAL.md",
    importedFinal: "Loaded your latest edits from _FINAL.md",
    syncTip: p => "Live-syncing to vault note: " + p + " (click to open in split tab)",
    resyncedToast: "Reloaded folder files while keeping your decisions & edits",
    auShow: "🎧 Audio",
    auShowTip: "Show / hide the audio dock",
    auModeLblOn: "Text + audio",
    auModeLblOff: "Text only",
    auModeShow: "Show the audio area — editor + audio (A)",
    auModeHide: "Text only — hide the whole audio area and give the space back to the editor (A)",
    auModeToastOn: "Editor + audio",
    auModeToastOff: "Text only — the whole area is the editor",
    docModeLblOn: "Document",
    docModeLblOff: "Unit editor",
    docModeShow: "Document layout — edit the Final note directly, cards on the other side (D)",
    docModeHide: "Unit layout — unit editor above the Final preview (D)",
    docModeToastOn: "Document layout — edit in the Final pane",
    docModeToastOff: "Unit layout — editor + Final preview",
    auPlay: "Play / pause",
    auPlayTip: "Play or pause the audio (Space)",
    auBack: "Back",
    auFwd: "Forward",
    auStepTip: "Jump distance",
    auCustom: "custom…",
    auLoop: "loop",
    auLoopTip: "Loop the audio (L)",
    auSpeedTip: "Playback speed",
    auFitTip: "Fit the whole waveform",
    auZoomInTip: "Zoom in (−)",
    auZoomOutTip: "Zoom out (=)",
    auBigTip: "Taller waveform",
    auCollapseTip: "Text only — hide the audio area (A)",
    auPickTip: "Pick another audio file from this folder",
    auNoAudio: "No audio file in this folder — drop an .mp3 / .wav / .m4a next to base.md",
    auPaneSync: "play/pause on switch",
    auPaneSyncTip: "Going to the audio plays it if paused · going to the editor pauses it (Tab)",
    auPaneAudio: "🎧 audio",
    auPaneEditor: "✎ editor",
    auPaneTip: "Switch the active pane: audio ⇄ editor (Tab or `)",
    auAudioActive: "audio pane active — Space and arrows drive the player",
    auEditorActive: "editor pane active — type away",
    auSwitchedPlaying: "audio playing",
    auSwitchedPaused: "audio paused",
    auMarkBtn: "⏱",
    auMarkTip: "Bookmark this unit at the current audio position (M) — click it to jump back there",
    auMarkHasTip: "Saved audio position for this unit — click to jump there, Alt+click to clear",
    auMarkSetToast: t => "Marked this unit at " + t,
    auMarkClearedToast: "Timestamp cleared",
    auMarkJumpTip: "Timestamps",
    auMarksCleared: "All timestamps cleared",
    auImport: "Import audio…",
    auImportBtn: "📥 Import audio",
    auImportTip: "Copy an audio file from your computer into this chapter folder",
    auImporting: "Copying the audio into the chapter folder…",
    auImportDone: n => "Copied " + n + " into the chapter folder",
    auImportBadType: "That file isn’t an audio file — use mp3, wav, m4a, ogg, flac, aac, opus or webm.",
    auImportNoFolder: "Open a chapter (a .lexreview file) first — the audio is copied next to it.",
    auImportFail: e => "Could not copy the audio: " + e,
    auDropHint: "…or drop an audio file here",
    auBigFile: n => "Large audio file (" + n + " MB) — waveform skipped, the seek bar still works. Convert to mp3/m4a for the full waveform.",
    auLoadedToast: n => "Audio loaded: " + n,
    auSpeedToast: v => "Playback speed " + v + "×",
    helpTitle: "How Comparative Editor Works in Obsidian",
    helpBody:
      "1) Name files in each chapter folder using the universal convention:\n" +
      "   • base.md — your base translation to review against.\n" +
      "   • original.md — the original source text in any language (shown underneath variants).\n" +
      "   • Any other .md / .txt files in the folder (e.g. sol.md, deepseek.md, deepl.md, claude.md…) are automatically aggregated as variants!\n" +
      "2) Works for any language pair — Latin-to-Latin (English ↔ French, Spanish ↔ German) or cross-script (English ↔ Arabic, Japanese ↔ English).\n" +
      "3) Right-click the chapter folder → “Open Chapter in Comparative Editor”:\n" +
      "   • Auto-creates & saves <chapter>.lexreview and live-syncs <chapter>_FINAL.md.\n" +
      "   • First open writes _FINAL.md from BASE. If you later edit _FINAL.md yourself, reopening Comparative Editor loads those edits instead of overwriting them with BASE.\n" +
      "   • Two edit layouts (header button or D): unit editor above the Final preview, or edit the Final document directly with the cards still interactive.\n" +
      "4) Shortcuts when Comparative Editor is focused: j / k prev/next · 1..9 load variant · 0 revert to BASE · Ctrl+Z undo · Ctrl+Enter Confirm & Next · Ctrl+Shift+Enter Not sure & Next · D document/unit layout.\n" +
      "5) Audio (listen while you revise):\n" +
      "   • Put the source audio (.mp3 / .wav / .m4a / .ogg / .flac …) in the SAME folder as base.md — next to it, wherever that folder lives in your vault. It is picked up automatically.\n" +
      "   • No audio there? Press the 📥 button in the dock (or “Import audio…” in the empty waveform) to pick a file from your computer — it is copied into that chapter folder for you. You can also drag a file straight onto the waveform.\n" +
      "   • The 🎧 button in the header shows or hides the waveform dock.\n" +
      "   • Space play/pause · ← → skip by the step (Shift = 5×) · Home / End start / end · L loop · A collapse the dock · − / = zoom the waveform.\n" +
      "   • Tab (or `) moves between the audio pane and the text editor. With “play/pause on switch” ticked (default), going to the audio starts it and going back to the editor pauses it — the same behaviour as the original audio plugin.\n" +
      "   • M (or the ⏱ chip on a unit) bookmarks that unit at the current audio position; click the chip later to jump back to the audio for that sentence. Alt+click the chip to clear it.\n" +
      "   • The player keeps running while you type and click cards — perfect to listen and revise at the same time."
  }
};

/* ───────── Language-Agnostic Alignment & Diff Engine (Latin & Non-Latin) ───────── */
const DIAC_AR = /[\u0617-\u061A\u064B-\u0652\u0670\u06D6-\u06ED]/g;
const APOS_VARIANTS = /[\u2018\u2019\u02BC\u2032]/g;
const PUNCT = /[«»"'“”‘’‚„‹›()[\]{}<>،؛.,:!?؟¡¿…—–\u0640\u200f\u200e\u3001\u3002\uFF01\uFF1F\uFF0C\uFF1B\uFF1A\u300C\u300D\u300E\u300F\uFF08\uFF09\u3010\u3011\u300A\u300B]/g;

const nrm = w => {
  const cleaned = w.replace(APOS_VARIANTS, "'")
    .replace(DIAC_AR, "")
    .replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(PUNCT, "");
  return cleaned || w.trim();
};
const WORD_TOK_RE = /[^\s—–]+[—–]?|[—–]+/g;
const words = t => (String(t || "").match(WORD_TOK_RE) || []);
const esc = s => String(s || "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

function tokenizeWithSpans(text, mode) {
  const s = String(text || "");
  const re = mode === "char" ? /[\s\S]\p{M}*/gu : new RegExp(WORD_TOK_RE.source, "g");
  const out = [];
  let m;
  while ((m = re.exec(s)) !== null) {
    out.push({ w: m[0], s: m.index, e: m.index + m[0].length });
  }
  return out;
}

function joinSpanItems(items, charMode) {
  if (charMode) return items.map(x => x.w).join("");
  let out = "";
  for (let k = 0; k < items.length; k++) {
    if (k > 0 && items[k - 1].e < items[k].s) out += " ";
    out += items[k].w;
  }
  return out;
}

function diffOps(aText, bText, mode) {
  const charMode = mode === "char";
  const A = tokenizeWithSpans(aText, mode);
  const B = tokenizeWithSpans(bText, mode);
  const KA = charMode ? A.map(x => x.w) : A.map(x => nrm(x.w));
  const KB = charMode ? B.map(x => x.w) : B.map(x => nrm(x.w));
  const n = A.length, m = B.length, stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);
  for (let i = n - 1; i >= 0; i--) {
    const row = i * stride, nextRow = (i + 1) * stride, ka = KA[i];
    for (let j = m - 1; j >= 0; j--) {
      dp[row + j] = ka === KB[j]
        ? dp[nextRow + j + 1] + 1
        : (dp[nextRow + j] >= dp[row + j + 1] ? dp[nextRow + j] : dp[row + j + 1]);
    }
  }
  const ops = []; let i = 0, j = 0;
  const push = (t, item) => { const L = ops[ops.length - 1]; if (L && L.t === t) L.w.push(item); else ops.push({ t, w: [item] }); };
  while (i < n && j < m) {
    if (KA[i] === KB[j]) { push("=", { a: A[i], b: B[j] }); i++; j++; }
    else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) { push("-", A[i]); i++; }
    else { push("+", B[j]); j++; }
  }
  while (i < n) push("-", A[i++]);
  while (j < m) push("+", B[j++]);
  return ops;
}
function renderDiffOpsHtml(ops, gran, includeDel) {
  const charMode = gran === "char";
  let prevAEnd = -1, prevBEnd = -1, html = "";
  ops.forEach((o, idx) => {
    if (o.t === "=") {
      const bItems = o.w.map(x => x.b);
      if (!charMode && html && prevBEnd !== bItems[0].s) html += " ";
      html += esc(joinSpanItems(bItems, charMode));
      prevAEnd = o.w[o.w.length - 1].a.e;
      prevBEnd = bItems[bItems.length - 1].e;
    } else if (o.t === "-") {
      if (includeDel) {
        if (!charMode && html && prevAEnd !== o.w[0].s) html += " ";
        html += "<del>" + esc(joinSpanItems(o.w, charMode)) + "</del>";
      }
      prevAEnd = o.w[o.w.length - 1].e;
    } else {
      if (!charMode && html && prevBEnd !== o.w[0].s) html += " ";
      html += "<ins>" + esc(joinSpanItems(o.w, charMode)) + "</ins>";
      prevBEnd = o.w[o.w.length - 1].e;
    }
  });
  return html;
}
function markup(aText, bText, gran) {
  return renderDiffOpsHtml(diffOps(aText, bText, gran), gran, true);
}
function markupInsOnly(aText, bText, gran) {
  return renderDiffOpsHtml(diffOps(aText, bText, gran), gran, false);
}
function diffStats(a, b, gran) {
  let p = 0, mi = 0;
  diffOps(a, b, gran).forEach(o => { if (o.t === "+") p += o.w.length; else if (o.t === "-") mi += o.w.length; });
  return { plus: p, minus: mi, same: p === 0 && mi === 0 };
}

function cleanSelectionText(sel, charGran) {
  if (!sel || !sel.rangeCount) return "";
  const range = sel.getRangeAt(0);
  const startEl = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
  const endEl   = range.endContainer.nodeType === 3   ? range.endContainer.parentElement   : range.endContainer;
  if (startEl && endEl && startEl.closest && startEl.closest("del") && startEl.closest("del") === endEl.closest("del")) return "";
  const frag = range.cloneContents();
  frag.querySelectorAll("del").forEach(d => d.remove());
  const raw = frag.textContent || "";
  return charGran ? raw.trim() : raw.replace(/[ \t]+/g, " ").trim();
}

function markupTracked(aText, bText, gran) {
  const charMode = gran === "char";
  const A = tokenizeWithSpans(aText, gran);
  const B = tokenizeWithSpans(bText, gran);
  const KA = charMode ? A.map(x => x.w) : A.map(x => nrm(x.w));
  const KB = charMode ? B.map(x => x.w) : B.map(x => nrm(x.w));
  const n = A.length, m = B.length, stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);
  for (let i = n - 1; i >= 0; i--) {
    const row = i * stride, nextRow = (i + 1) * stride, ka = KA[i];
    for (let j = m - 1; j >= 0; j--) {
      dp[row + j] = ka === KB[j]
        ? dp[nextRow + j + 1] + 1
        : (dp[nextRow + j] >= dp[row + j + 1] ? dp[nextRow + j] : dp[row + j + 1]);
    }
  }

  const rawOps = [];
  let i = 0, j = 0;
  const push = (t, item) => {
    const L = rawOps[rawOps.length - 1];
    if (L && L.t === t && !(!charMode && t === "=")) L.items.push(item);
    else rawOps.push({ t, items: [item] });
  };
  while (i < n && j < m) {
    if (KA[i] === KB[j]) { push("=", { a: A[i], b: B[j] }); i++; j++; }
    else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) { push("-", A[i]); i++; }
    else { push("+", B[j]); j++; }
  }
  while (i < n) push("-", A[i++]);
  while (j < m) push("+", B[j++]);

  let cursorPos = 0, lastDel = null;
  let prevAEnd = -1, prevBEnd = -1, html = "";
  rawOps.forEach((op, idx) => {
    if (op.t === "=") {
      const firstItem = op.items[0], lastItem = op.items[op.items.length - 1];
      const s = firstItem.a.s, e = lastItem.a.e;
      const bItems = op.items.map(x => x.b);
      const txt = joinSpanItems(bItems, charMode);
      if (!charMode && idx > 0 && prevBEnd !== firstItem.b.s) html += " ";
      let insPos = e;
      if (!charMode) {
        const pRe = /[.,;:!?؟،؛»"')\]}—–]+$/;
        const ma = lastItem.a.w.match(pRe), mb = lastItem.b.w.match(pRe);
        if (ma && (!mb || mb[0] !== ma[0])) insPos = e - ma[0].length;
      }
      cursorPos = insPos;
      lastDel = null;
      prevAEnd = lastItem.a.e;
      prevBEnd = lastItem.b.e;
      html += '<span class="eq" data-s="' + s + '" data-e="' + e + '">' + esc(txt) + '</span>';
      return;
    }
    if (op.t === "-") {
      const first = op.items[0], last = op.items[op.items.length - 1];
      const s = first.s, e = last.e;
      const txt = joinSpanItems(op.items, charMode);
      if (!charMode && idx > 0 && prevAEnd !== first.s) html += " ";
      cursorPos = e;
      lastDel = { s, e };
      prevAEnd = e;
      html += '<del data-s="' + s + '" data-e="' + e + '">' + esc(txt) + '</del>';
      return;
    }
    const first = op.items[0], last = op.items[op.items.length - 1];
    const s = lastDel ? lastDel.s : cursorPos;
    const e = lastDel ? lastDel.e : cursorPos;
    const txt = joinSpanItems(op.items, charMode);
    if (!charMode && idx > 0 && prevBEnd !== first.s) html += " ";
    lastDel = null;
    prevBEnd = last.e;
    html += '<ins data-s="' + s + '" data-e="' + e + '">' + esc(txt) + '</ins>';
  });
  return html;
}

function resolveDiffReplace(sel, charGran, vtSelector, unitSelector) {
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const startNode = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
  const endNode   = range.endContainer.nodeType === 3   ? range.endContainer.parentElement   : range.endContainer;
  if (!startNode || !endNode || !startNode.closest || !endNode.closest) return null;
  const vtEl = startNode.closest(vtSelector);
  if (!vtEl || endNode.closest(vtSelector) !== vtEl) return null;
  if (typeof vtEl.__baseText !== "string") return null;

  const walker = document.createTreeWalker(vtEl, NodeFilter.SHOW_TEXT);
  const items = [];
  let tn;
  while ((tn = walker.nextNode())) {
    if (!range.intersectsNode(tn)) continue;
    const cs = (tn === range.startContainer) ? range.startOffset : 0;
    const ce = (tn === range.endContainer) ? range.endOffset : tn.nodeValue.length;
    const slice = tn.nodeValue.slice(cs, ce);
    if (!slice) continue;
    const spanEl = tn.parentElement && tn.parentElement.closest("[data-s]");
    if (!spanEl || !vtEl.contains(spanEl)) continue;
    if (!charGran && !slice.trim()) continue;
    items.push({ el: spanEl, tag: spanEl.tagName, cs, ce });
  }
  while (items.length && items[items.length - 1].tag === "DEL") items.pop();
  if (!items.some(x => x.tag === "INS")) return null;

  const replacement = cleanSelectionText(sel, charGran);
  if (!replacement) return null;

  const first = items[0], last = items[items.length - 1];
  let s = Number(first.el.dataset.s);
  let e = Number(last.el.dataset.e);
  if (charGran && first.el.classList.contains("eq")) s = Number(first.el.dataset.s) + first.cs;
  if (charGran && last.el.classList.contains("eq"))  e = Number(last.el.dataset.s) + last.ce;
  const baseText = vtEl.__baseText;
  s = Math.max(0, Math.min(s, baseText.length));
  e = Math.max(s, Math.min(e, baseText.length));

  const unitEl = vtEl.closest(unitSelector);
  const unitKey = unitEl ? unitEl.dataset.key : null;
  if (!unitKey) return null;
  return { unitKey, baseText, s, e, replacement, oldText: baseText.slice(s, e) };
}

const NUM_WORDS = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16",
  seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20", thirty: "30", forty: "40", fifty: "50",
  sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100", thousand: "1000", million: "1000000",
  first: "1", second: "2", third: "3", fourth: "4", fifth: "5", sixth: "6", seventh: "7", eighth: "8", ninth: "9",
  tenth: "10", eleventh: "11", twelfth: "12", thirteenth: "13", fourteenth: "14", fifteenth: "15",
  sixteenth: "16", seventeenth: "17", eighteenth: "18", nineteenth: "19", twentieth: "20",
  thirtieth: "30", fortieth: "40", fiftieth: "50", sixtieth: "60", seventieth: "70", eightieth: "80", ninetieth: "90"
};
const TENS_MAP = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ONES_MAP = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9
};
function normDigits(s) {
  return String(s || "")
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0));
}
function normTok(w) {
  let c = normDigits(w)
    .replace(APOS_VARIANTS, "'")
    .replace(DIAC_AR, "")
    .replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(PUNCT, "")
    .replace(/[*_~#\-]/g, "")
    .toLowerCase();
  c = c.replace(/^[$€£¥]+/, "").replace(/[%$€£¥]+$/, "");
  const ordM = c.match(/^(\d+)(?:st|nd|rd|th)$/);
  if (ordM) c = ordM[1];
  return NUM_WORDS[c] || c;
}
function toks(t) { return String(t || "").split(/[\s—–]+/).filter(Boolean); }
const _ntokCache = new Map();
function ntok(t) {
  const key = String(t || "");
  let hit = _ntokCache.get(key);
  if (hit !== undefined) return hit;
  if (_ntokCache.size > 4096) _ntokCache.clear();
  const out = [];
  toks(key).forEach(raw => {
    if (raw.includes("-")) {
      const rawParts = normDigits(raw).toLowerCase().replace(PUNCT, "").replace(/[*_~#]/g, "").split("-").filter(Boolean);
      if (rawParts.length === 2 && TENS_MAP[rawParts[0]] && ONES_MAP[rawParts[1]]) {
        out.push(String(TENS_MAP[rawParts[0]] + ONES_MAP[rawParts[1]]));
        return;
      }
      raw.split("-").map(normTok).forEach(p => { if (p) out.push(p); });
      return;
    }
    const n = normTok(raw);
    if (n) out.push(n);
  });
  _ntokCache.set(key, out);
  return out;
}

function simRatio(aText, bText) {
  const a = ntok(aText), b = ntok(bText);
  if (!a.length || !b.length) return 0;
  const n = a.length, m = b.length;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let i = n - 1; i >= 0; i--) {
    const ai = a[i];
    for (let j = m - 1; j >= 0; j--) {
      cur[j] = ai === b[j] ? prev[j + 1] + 1 : (prev[j] >= cur[j + 1] ? prev[j] : cur[j + 1]);
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return 2 * prev[0] / (n + m);
}

const HEADING_RE = /^#{1,6}\s+\S/;
const HR_RE = /^(?:---|\*\*\*|___)\s*$/;

function headingLevel(s) {
  const m = String(s || "").trim().match(/^(#{1,6})\s+\S/);
  return m ? m[1].length : 0;
}

function paraSimRatio(aText, bText) {
  const la = headingLevel(aText), lb = headingLevel(bText);
  if (la || lb) {
    if (!la || !lb) return 0;
    if (String(aText).trim() === String(bText).trim()) return 1;
    const lex = simRatio(aText, bText);
    return la === lb ? Math.max(0.85, lex) : 0.55 * lex;
  }
  return simRatio(aText, bText);
}

function parseParagraphs(text) {
  const lines = String(text || "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").split("\n");
  const out = []; let cur = [];
  const flush = () => {
    if (cur.length) {
      out.push(cur.join(" ").replace(/[ \t]+/g, " ").trim());
      cur = [];
    }
  };
  lines.forEach(ln => {
    const t = ln.trim();
    if (!t || HR_RE.test(t)) { flush(); return; }
    if (HEADING_RE.test(t)) { flush(); out.push(t.replace(/[ \t]+/g, " ")); return; }
    cur.push(t);
  });
  flush();
  return out.filter(x => x.length);
}

/* Multilingual abbreviation guard (English, French, Spanish, German, titles, initials) */
const ABBR_RE = /(?:\b(?:Dr|Mr|Mrs|Ms|Prof|Pr|Mme|Mlle|Mgr|Msgr|Fr|Br|Sr|Sra|Srta|Jr|St|Ste|Gen|Col|Maj|Capt|Lt|Sgt|Cpl|Pvt|Adm|Brig|Cmdr|Supt|Rev|Hon|Pres|Gov|Sen|Rep|Exec|Dir|Inst|Min|Amb|Dept|Assn|Assoc|Asst|vs|etc|al|approx|ca|cf|viz|esp|env|av|bd|chap|inc|ltd|corp|co|no|nos|vol|vols|ch|pp|fig|figs|art|sec|ed|eds|trans|transl|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|e\.g|i\.e|z\.B|bzw|usw)\.|(?:\b[A-ZÀ-ÖØ-Þ]\.?){1,4}\.)[»"”’'›)\]]*$/i;
function splitSentences(p) {
  const trimmed = String(p || "").trim();
  if (!trimmed) return [];
  if (HEADING_RE.test(trimmed)) return [trimmed];
  const raw = trimmed.split(/(?<=[.!?\u061F\u3002\uFF01\uFF1F][»"”’'›)\]]*)\s+/).map(x => x.trim()).filter(Boolean);
  const out = [];
  raw.forEach(seg => {
    if (!/[\p{L}\p{N}]/u.test(seg)) {
      if (out.length) out[out.length - 1] += " " + seg;
      return;
    }
    if (out.length && ABBR_RE.test(out[out.length - 1])) out[out.length - 1] += " " + seg;
    else out.push(seg);
  });
  return out.length ? out : [trimmed];
}

function extractAnchors(t) {
  const nums = [], rare = [];
  ntok(t).forEach(w => {
    const ms = w.match(/\d+(?:\.\d+)?/g);
    if (ms) nums.push(...ms);
    else if (w.length >= 5) rare.push(w);
  });
  return { nums, rare };
}
function multisetDice(arrA, arrB) {
  if (!arrA.length || !arrB.length) return 0;
  const cnt = {};
  arrB.forEach(x => { cnt[x] = (cnt[x] || 0) + 1; });
  let hits = 0;
  arrA.forEach(x => { if (cnt[x] > 0) { hits++; cnt[x]--; } });
  return 2 * hits / (arrA.length + arrB.length);
}
function origSimFn(scale) {
  return (a, b) => {
    const ha = headingLevel(a), hb = headingLevel(b);
    if (ha || hb) {
      if (!ha || !hb) return 0;
      if (String(a).trim() === String(b).trim()) return 1;
      return ha === hb ? 0.92 : 0.65;
    }
    const la = (toks(a).length || a.length) * scale;
    const lb = (toks(b).length || b.length);
    const lSim = (!la || !lb) ? 0 : (Math.min(la, lb) + 1.8) / (Math.max(la, lb) + 1.8);
    const lex = simRatio(a, b);
    const aa = extractAnchors(a), ab = extractAnchors(b);
    let anchorBonus = 0;
    if (aa.nums.length || ab.nums.length) {
      const nd = multisetDice(aa.nums, ab.nums);
      anchorBonus += nd > 0 ? 0.24 * nd : -0.08;
    }
    if (aa.rare.length && ab.rare.length) {
      anchorBonus += 0.18 * multisetDice(aa.rare, ab.rare);
    }
    const qa = /[?\u061F\uFF1F]/.test(a), qb = /[?\u061F\uFF1F]/.test(b);
    const qBonus = (qa && qb) ? 0.08 : (qa !== qb ? -0.04 : 0);
    return Math.max(0, Math.min(1, 0.70 * lSim + 0.30 * lex + anchorBonus + qBonus));
  };
}

function dpAlign(A, B, simFn, opt) {
  opt = opt || {};
  const delC = opt.del !== undefined ? opt.del : 1.2,
        insC = opt.ins !== undefined ? opt.ins : 1.2,
        joinPen = opt.joinPen !== undefined ? opt.joinPen : 0.18;
  const maxA = opt.maxA !== undefined ? opt.maxA : (opt.maxSpan !== undefined ? opt.maxSpan : 5);
  const maxB = opt.maxB !== undefined ? opt.maxB : (opt.maxSpan !== undefined ? opt.maxSpan : 5);
  const noHeadSpan = !!opt.noHeadingSpan;
  const n = A.length, m = B.length, INF = 1e9;
  const isH_A = noHeadSpan ? A.map(x => headingLevel(x) > 0) : null;
  const isH_B = noHeadSpan ? B.map(x => headingLevel(x) > 0) : null;
  const spanOk = (flags, s, len) => {
    if (!flags) return true;
    for (let k = 0; k < len; k++) if (flags[s + k]) return false;
    return true;
  };
  const S = [];
  for (let i = 0; i < n; i++) { S.push([]); for (let j = 0; j < m; j++) S[i].push(simFn(A[i], B[j])); }
  const dp = [], bt = [];
  for (let i = 0; i <= n; i++) { dp.push(new Float64Array(m + 1).fill(INF)); bt.push(new Array(m + 1).fill(null)); }
  dp[0][0] = 0;
  const relax = (v, ni, nj, op) => { if (v < dp[ni][nj] - 1e-12) { dp[ni][nj] = v; bt[ni][nj] = op; } };
  const rangeArr = (s, len) => { const r = []; for (let k = 0; k < len; k++) r.push(s + k); return r; };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const d = dp[i][j]; if (d === INF) continue;
    if (i < n && j < m) relax(d + 2 * (1 - S[i][j]), i + 1, j + 1, { t: "p", a: [i], b: [j] });
    if (i < n) relax(d + delC, i + 1, j, { t: "p", a: [i], b: [] });
    if (j < m) relax(d + insC, i, j + 1, { t: "p", a: [], b: [j] });
    if (i < n && (!isH_A || !isH_A[i])) {
      for (let k = 2; k <= maxB; k++) {
        if (j + k <= m && spanOk(isH_B, j, k)) {
          const s = simFn(A[i], B.slice(j, j + k).join(" "));
          relax(d + (1 + k) * (1 - s) + (k - 1) * joinPen, i + 1, j + k, { t: "p", a: [i], b: rangeArr(j, k) });
        }
      }
    }
    if (j < m && (!isH_B || !isH_B[j])) {
      for (let k = 2; k <= maxA; k++) {
        if (i + k <= n && spanOk(isH_A, i, k)) {
          const s = simFn(A.slice(i, i + k).join(" "), B[j]);
          relax(d + (k + 1) * (1 - s) + (k - 1) * joinPen, i + k, j + 1, { t: "p", a: rangeArr(i, k), b: [j] });
        }
      }
    }
  }
  const out = []; let i = n, j = m;
  while (i > 0 || j > 0) {
    const op = bt[i][j]; if (!op) break;
    out.push(op);
    i = op.a.length ? op.a[0] : i;
    j = op.b.length ? op.b[0] : j;
  }
  return out.reverse();
}

function alignOriginalUnits(baseItems, origItems) {
  const map = baseItems.map(() => []);
  if (!origItems || !origItems.length || !baseItems.length) return map;
  if (origItems.length === 1) {
    baseItems.forEach((_, i) => map[i].push(0));
    return map;
  }
  const totB = baseItems.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1;
  const totO = origItems.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1;
  const maxA = Math.min(baseItems.length, Math.max(4, Math.ceil(baseItems.length / origItems.length) + 3));
  const maxB = Math.min(origItems.length, Math.max(4, Math.ceil(origItems.length / baseItems.length) + 3));
  const ops = dpAlign(baseItems, origItems, origSimFn(totO / totB), {
    del: 1.08, ins: 1.08, joinPen: 0.20, maxA, maxB
  });
  const extras = [];
  ops.forEach(op => {
    if (op.a.length && op.b.length) {
      op.a.forEach(aIdx => {
        op.b.forEach(bIdx => {
          if (!map[aIdx].includes(bIdx)) map[aIdx].push(bIdx);
        });
      });
    } else if (!op.a.length) extras.push(...op.b);
  });
  extras.sort((x, y) => x - y).forEach(b => {
    let target = 0;
    for (let a = 0; a < baseItems.length; a++) {
      const first = map[a][0];
      if (first !== undefined && first < b) target = a;
    }
    if (!map[target].includes(b)) map[target].push(b);
  });
  for (let a = 0; a < baseItems.length; a++) {
    if (!map[a].length) {
      let best = -1;
      for (let d = 1; d < baseItems.length; d++) {
        if (a - d >= 0 && map[a - d].length) { best = map[a - d][map[a - d].length - 1]; break; }
        if (a + d < baseItems.length && map[a + d].length) { best = map[a + d][0]; break; }
      }
      if (best >= 0) map[a].push(best);
    }
  }
  map.forEach(arr => arr.sort((x, y) => x - y));
  return map;
}

/* Partition target paragraphs' sentences across baseParas (1:1, 1:M, and N:1 cross-paragraph splits) */
function alignParasToBaseSents(baseParas, baseParaSents, targetParas, isSource) {
  const out = baseParas.map(() => []);
  const mergedAway = {};
  if (!targetParas || !targetParas.length || !baseParas.length) return { sentsByPara: out, mergedAway };

  if (targetParas.length === baseParas.length &&
      baseParas.every((bp, i) => (headingLevel(bp) > 0) === (headingLevel(targetParas[i]) > 0))) {
    baseParas.forEach((_, i) => { out[i] = splitSentences(targetParas[i]); });
    return { sentsByPara: out, mergedAway };
  }

  const totB = baseParas.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1;
  const totT = targetParas.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1;
  const pSim = isSource ? origSimFn(totT / totB) : paraSimRatio;
  const ops = dpAlign(baseParas, targetParas, pSim, isSource
    ? { del: 1.08, ins: 1.08, joinPen: 0.20, maxSpan: 3, noHeadingSpan: true }
    : { del: 1.15, ins: 1.15, joinPen: 0.18, maxSpan: 3, noHeadingSpan: true }
  );

  const firstBForA = new Array(baseParas.length).fill(undefined);
  const extraB = [];

  ops.forEach(op => {
    if (!op.a.length) { extraB.push(...op.b); return; }
    if (!op.b.length) return;
    op.a.forEach(a => { if (firstBForA[a] === undefined) firstBForA[a] = op.b[0]; });

    if (op.a.length === 1) {
      const pi = op.a[0];
      op.b.forEach(b => out[pi].push(...splitSentences(targetParas[b])));
      return;
    }

    const bSents = [];
    op.b.forEach(b => bSents.push(...splitSentences(targetParas[b])));
    if (!bSents.length) return;

    if (bSents.length === 1) {
      if (isSource) {
        op.a.forEach(pi => out[pi].push(bSents[0]));
      } else {
        out[op.a[0]].push(bSents[0]);
        op.a.slice(1).forEach(pi => { mergedAway[pi] = true; });
      }
      return;
    }

    const combA = [], ownerPara = [];
    op.a.forEach(pi => {
      baseParaSents[pi].forEach(s => { combA.push(s); ownerPara.push(pi); });
    });
    if (!combA.length) {
      out[op.a[0]].push(...bSents);
      return;
    }
    const sSim = isSource
      ? origSimFn((bSents.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1) /
                  (combA.reduce((s, x) => s + (toks(x).length || x.length), 0) || 1))
      : simRatio;
    const sOps = dpAlign(combA, bSents, sSim, isSource
      ? { del: 1.08, ins: 1.08, joinPen: 0.20, maxSpan: 5 }
      : { del: 1.2, ins: 1.2, joinPen: 0.16, maxSpan: 5 }
    );
    let lastPara = op.a[0];
    const assignedPara = new Array(bSents.length).fill(undefined);
    sOps.forEach(sop => {
      let targetPi;
      if (sop.a.length) {
        targetPi = ownerPara[sop.a[0]];
        lastPara = targetPi;
        if (!isSource && sop.b.length) {
          sop.a.forEach(ai => {
            if (ownerPara[ai] !== targetPi) mergedAway[ownerPara[ai]] = true;
          });
        }
      } else {
        targetPi = lastPara;
      }
      sop.b.forEach(bi => {
        if (assignedPara[bi] === undefined) assignedPara[bi] = targetPi;
      });
    });
    bSents.forEach((s, bi) => {
      const pi = assignedPara[bi] !== undefined ? assignedPara[bi] : op.a[0];
      out[pi].push(s);
    });
    if (isSource) {
      op.a.forEach((pi, idx) => {
        if (!out[pi].length) {
          for (let d = 1; d < op.a.length; d++) {
            if (idx - d >= 0 && out[op.a[idx - d]].length) {
              const prevArr = out[op.a[idx - d]];
              out[pi].push(prevArr[prevArr.length - 1]);
              break;
            }
            if (idx + d < op.a.length && out[op.a[idx + d]].length) {
              out[pi].push(out[op.a[idx + d]][0]);
              break;
            }
          }
        }
      });
    }
  });

  if (extraB.length) {
    extraB.slice().sort((x, y) => x - y).forEach(b => {
      let target = 0, attachBefore = true;
      for (let a = 0; a < baseParas.length; a++) {
        if (firstBForA[a] !== undefined && firstBForA[a] < b) { target = a; attachBefore = false; }
      }
      if (headingLevel(baseParas[target]) > 0) {
        if (!attachBefore && target + 1 < baseParas.length && headingLevel(baseParas[target + 1]) === 0) target = target + 1;
        else if (target > 0 && headingLevel(baseParas[target - 1]) === 0) target = target - 1;
      }
      const extraSents = splitSentences(targetParas[b]);
      if (attachBefore) out[target] = extraSents.concat(out[target]);
      else out[target].push(...extraSents);
    });
  }

  return { sentsByPara: out, mergedAway };
}

const SENT_END_RE = /[.!?\u061F\u3002\uFF01\uFF1F]/;
function isSingleDocTitle(paras) {
  if (!paras || paras.length <= 1) return false;
  const first = paras[0];
  if (toks(first).length > 14 || SENT_END_RE.test(first)) return false;
  const lvl = headingLevel(first);
  if (lvl > 0) {
    return !paras.slice(1).some(p => { const l = headingLevel(p); return l > 0 && l <= lvl; });
  }
  return true;
}

function buildData(docs, T) {
  const activeModels = modelsFromDocs(docs);
  const baseRaw = docs[BASE] || "";
  const origRaw = docs[ORIGINAL] || docs.SOURCE || "";
  const baseParas = parseParagraphs(baseRaw);
  let docTitle = "";
  if (isSingleDocTitle(baseParas)) {
    docTitle = baseParas.shift();
  }
  const baseParaSents = baseParas.map(bp => splitSentences(bp));

  const variantParas = {}, warnings = [];
  activeModels.forEach(m => {
    let ps = parseParagraphs(docs[m] || "");
    if (!ps.length) return;
    if (docTitle && ps.length > 1 && toks(ps[0]).length <= 16 && !SENT_END_RE.test(ps[0]) && isSingleDocTitle(ps)) {
      ps = ps.slice(1);
    }
    variantParas[m] = ps;
    if (ps.length !== baseParas.length) {
      warnings.push(T("paraCountWarn")(m, ps.length, baseParas.length));
    }
  });
  let srcTitle = "", srcParas = [];
  if (origRaw && origRaw.trim()) {
    srcParas = parseParagraphs(origRaw);
    if (docTitle && srcParas.length > 1 && toks(srcParas[0]).length <= 16 && !SENT_END_RE.test(srcParas[0]) && isSingleDocTitle(srcParas)) {
      srcTitle = srcParas.shift();
    }
  }

  const srcAligned = srcParas.length ? alignParasToBaseSents(baseParas, baseParaSents, srcParas, true) : null;
  const varAligned = {};
  Object.keys(variantParas).forEach(m => {
    varAligned[m] = alignParasToBaseSents(baseParas, baseParaSents, variantParas[m], false);
  });

  const paras = [];
  baseParas.forEach((bpText, pi) => {
    const A = baseParaSents[pi];
    const srcSents = srcAligned ? (srcAligned.sentsByPara[pi] || []) : [];
    const B = {}, ops = {};
    activeModels.forEach(m => {
      if (!varAligned[m]) return;
      B[m] = varAligned[m].sentsByPara[pi] || [];
      ops[m] = B[m].length ? dpAlign(A, B[m], simRatio, { del: 1.2, ins: 1.2, joinPen: 0.16, maxSpan: 5 }) : [];
    });

    const par = A.map((_, i) => i);
    const find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    const union = (x, y) => { x = find(x); y = find(y); if (x !== y) par[Math.max(x, y)] = Math.min(x, y); };
    activeModels.forEach(m => { (ops[m] || []).forEach(op => { if (op.a.length > 1) op.a.slice(1).forEach(x => union(op.a[0], x)); }); });

    const clList = [], seen = {};
    A.forEach((_, i) => { const r = find(i); if (seen[r] === undefined) { seen[r] = clList.length; clList.push([]); } clList[seen[r]].push(i); });

    const unitBases = clList.map(cl => cl.map(i => A[i]).join(" "));
    const unitSrcMap = srcSents.length ? alignOriginalUnits(unitBases, srcSents) : null;

    const assignedMap = {};
    activeModels.forEach(m => {
      if (!ops[m]) return;
      const assign = {}; let last = null;
      ops[m].forEach(op => {
        let target;
        if (op.a.length) { target = seen[find(op.a[0])]; last = target; }
        else target = last === null ? 0 : last;
        op.b.forEach(b => { if (assign[b] === undefined) assign[b] = target; });
      });
      assignedMap[m] = assign;
    });

    const units = [];
    clList.forEach((cl, ci) => {
      const base = unitBases[ci];
      const v = {}, sim = {}, miss = {};
      activeModels.forEach(m => {
        if (!ops[m]) { miss[m] = "absent"; return; }
        const assign = assignedMap[m] || {};
        const js = Object.keys(assign).filter(b => assign[b] === ci).map(Number).sort((x, y) => x - y);
        const text = js.map(j => B[m][j]).join(" ");
        if (text) { v[m] = text; sim[m] = Math.round(simRatio(base, text) * 100) / 100; }
        else {
          const mergedInPara = ops[m].some(op => op.a.some(a => a !== cl[0] && find(a) === find(cl[0])) && op.b.length);
          const mergedCrossPara = !!(varAligned[m] && varAligned[m].mergedAway[pi]);
          miss[m] = (mergedInPara || mergedCrossPara) ? "merged" : "absent";
        }
      });
      let src = "";
      if (unitSrcMap && unitSrcMap[ci]) {
        src = unitSrcMap[ci].map(si => srcSents[si]).join(" ");
      }
      units.push({ i: ci, base, v, sim, miss, src });
    });

    if (!clList.length) {
      const addU = [];
      activeModels.forEach(m => {
        if (B[m] && B[m].length) addU.push({ m, text: B[m].join(" ") });
      });
      if (addU.length) {
        const v = {}, sim = {};
        addU.forEach(o => { v[o.m] = o.text; sim[o.m] = 0; });
        units.push({ i: units.length, base: "", v, sim, miss: {}, extra: true });
      }
    }

    units.forEach(u => {
      u.pair = {};
      const ms = Object.keys(u.v);
      for (let x = 0; x < ms.length; x++) for (let y = x + 1; y < ms.length; y++)
        u.pair[ms[x] + "_" + ms[y]] = Math.round(simRatio(u.v[ms[x]], u.v[ms[y]]) * 100) / 100;
    });

    paras.push({ p: pi + 1, units });
  });

  paras.forEach(p => p.units.forEach((u, i) => u.i = i));
  const displayTitle = docTitle || (baseParas[0] || "").slice(0, 60) || T("untitledDoc");
  return { title: displayTitle, docTitle, srcTitle, hasSource: !!srcParas.length, models: activeModels, paras, warnings, docs };
}


/* Map an externally-edited _FINAL.md back onto unit slots without dropping text. */
function canonFinalText(s) {
  return parseParagraphs(s).join("\n\n");
}
function splitSentsProportionally(sents, nUnits) {
  const out = [];
  for (let i = 0; i < nUnits; i++) out.push([]);
  if (nUnits <= 1) { if (nUnits === 1) out[0] = sents.slice(); return out; }
  if (!sents.length) return out;
  const lens = sents.map(s => Math.max(1, toks(s).length));
  const total = lens.reduce((a, b) => a + b, 0);
  const target = total / nUnits;
  let u = 0, acc = 0;
  sents.forEach((s, i) => {
    if (u < nUnits - 1 && acc >= (u + 1) * target && out[u].length) u++;
    out[u].push(s);
    acc += lens[i];
  });
  return out;
}
function assignSentencesToUnits(unitTexts, sents) {
  const n = unitTexts.length;
  const assigned = [];
  for (let i = 0; i < n; i++) assigned.push([]);
  if (!n || !sents.length) return assigned;
  if (n === 1) { assigned[0] = sents.slice(); return assigned; }
  if (sents.length === n) {
    sents.forEach((s, i) => assigned[i].push(s));
    return assigned;
  }
  const ops = dpAlign(unitTexts, sents, simRatio, { del: 1.2, ins: 1.2, joinPen: 0.16, maxSpan: 5 });
  let last = 0;
  ops.forEach(op => {
    if (op.a.length && op.b.length) {
      if (op.a.length === 1) {
        op.b.forEach(bi => assigned[op.a[0]].push(sents[bi]));
        last = op.a[0];
      } else if (op.b.length === 1) {
        assigned[op.a[0]].push(sents[op.b[0]]);
        last = op.a[op.a.length - 1];
      } else {
        const chunks = splitSentsProportionally(op.b.map(bi => sents[bi]), op.a.length);
        op.a.forEach((ai, i) => { if (chunks[i] && chunks[i].length) assigned[ai].push(...chunks[i]); });
        last = op.a[op.a.length - 1];
      }
    } else if (op.b.length) {
      op.b.forEach(bi => assigned[last].push(sents[bi]));
    } else if (op.a.length) {
      last = op.a[op.a.length - 1];
    }
  });
  return assigned;
}

/* ───────── Universal Folder Scanner: base.md + original.md + ALL other files = variants ───────── */
function isIgnoredFile(filename, finalSuffix) {
  const lower = filename.toLowerCase();
  if (!/\.(md|txt|markdown)$/i.test(lower)) return true;
  if (finalSuffix && lower.endsWith(finalSuffix.toLowerCase())) return true;
  if (/(?:^|[_\-\s.])final\.(?:md|txt|markdown)$/i.test(lower)) return true;
  return false;
}

function scanChapterFolder(folder, finalSuffix) {
  let existingProj = null;
  const allFiles = [];
  for (const child of folder.children || []) {
    if (child instanceof TFile) {
      if (child.extension === "lexreview") { existingProj = child; continue; }
      if (isIgnoredFile(child.name, finalSuffix)) continue;
      allFiles.push(child);
    }
  }

  /* 1) Find base.md (exact "base.*" first, then "*_base.*"; legacy fallback to "*opus*" ONLY if no base file exists) */
  let baseFile =
    allFiles.find(f => /^base\.(?:md|txt|markdown)$/i.test(f.name)) ||
    allFiles.find(f => /(?:^|[_\-\s.])base\.(?:md|txt|markdown)$/i.test(f.name)) ||
    allFiles.find(f => /(?:^|[_\-\s.])opus(?:[_\-\s.]|\.(?:md|txt|markdown)$)/i.test(f.name)) ||
    null;

  /* 2) Find original.md (exact "original.*" first, then "*_original.*" / "*_source.*") */
  let originalFile =
    allFiles.find(f => f !== baseFile && /^original\.(?:md|txt|markdown)$/i.test(f.name)) ||
    allFiles.find(f => f !== baseFile && /(?:^|[_\-\s.])(?:original|orig|source)\.(?:md|txt|markdown)$/i.test(f.name)) ||
    null;

  /* 3) Every other .md/.txt/.markdown file in the folder is aggregated as a variant */
  const candidates = allFiles.filter(f => f !== baseFile && f !== originalFile);

  const folderName = (folder && folder.name && folder.path !== "/") ? folder.name : "";
  const previewNames = candidates.map(f => extractVariantName(f.name, folderName));
  if (originalFile) previewNames.push("ORIGINAL");
  return {
    baseFile,
    originalFile,
    candidates,
    existingProj,
    previewNames,
    valid: !!(baseFile && (candidates.length >= 1 || originalFile))
  };
}

async function readFolderDocs(vault, folder, finalSuffix) {
  const scan = scanChapterFolder(folder, finalSuffix);
  if (!scan.baseFile) return null;
  const docs = { [BASE]: await vault.read(scan.baseFile) };
  const found = { [BASE]: scan.baseFile };
  if (scan.originalFile) {
    docs[ORIGINAL] = await vault.read(scan.originalFile);
    found[ORIGINAL] = scan.originalFile;
  }
  const folderName = (folder && folder.name && folder.path !== "/") ? folder.name : "";

  for (const file of scan.candidates) {
    const txt = await vault.read(file);
    if (!txt || !txt.trim()) continue;
    let vName = extractVariantName(file.name, folderName);
    if (vName === BASE || vName === ORIGINAL || vName === "SOURCE") vName = vName + "_ALT";
    let unique = vName, idx = 2;
    while (docs[unique]) { unique = vName + "_" + (idx++); }
    docs[unique] = txt;
    found[unique] = file;
  }
  const variantCount = Object.keys(docs).filter(k => k !== BASE && k !== ORIGINAL).length;
  if (variantCount < 1 && !docs[ORIGINAL]) return null;
  return { docs, found };
}

function deriveChapterStem(folder, baseFile) {
  if (folder && folder.name && folder.path !== "/") return folder.name;
  if (baseFile) {
    const stripped = baseFile.basename.replace(/[_\-\s]*(?:base|opus)[_\-\s]*/ig, "").trim();
    if (stripped) return stripped;
  }
  return "chapter";
}

/* ═══════════════════════════════════════════════════════════════════════════
   LexReviewView — TextFileView backed directly by <chapter>.lexreview in vault
   ═══════════════════════════════════════════════════════════════════════════ */
class LexReviewView extends TextFileView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.project = null;
    this.DATA = null;
    this.U = {};
    this.ORDER = [];
    this.PAR = {};
    this.choice = {};
    this.edits = {};
    this.confirmed = {};
    this.pending = {};
    this.curKey = null;
    this.curLoaded = null;
    this.hist = {};
    this.diffOn = this.plugin.settings.defaultWordDiffs !== false;
    this.showAll = false;
    this.peekKeys = new Set();
    this.foldedKeys = new Set();
    this.showSource = true;
    this.charMode = false;
    this.diffPrevOn = false;
    this.programmatic = false;
    this.edSel = { s: 0, e: 0 };
    this.selText = "";
    this.modalKind = null;
    this.finalSyncTimer = null;
    this.typingUiTimer = null;
    this.typingSaveTimer = null;
    this.navSaveTimer = null;
    this._pendingUiKey = null;
    this.syncStatus = "idle"; // "idle" | "saving" | "err"
    this.finalMap = {};
    this.unitEls = {};
    this.unitWords = {};
    this.totalFinalWords = 0;
    this._markedCur = null;

    /* ── audio dock state (ported from Audio Transcript Review) ── */
    this.audio = null;          // { el, url, name, path, dur, peaks, bucket, sr }
    this.audioOpen = this.plugin.settings.audioDockOpen !== false;
    this.audioBig = !!this.plugin.settings.audioBigWave;
    this.auLoop = !!this.plugin.settings.audioLoop;
    this.auSpeed = this.plugin.settings.audioSpeed || 1;
    this.auStep = this.plugin.settings.audioSkipSeconds || 5;
    this.auPaneSync = this.plugin.settings.audioPaneSync !== false;
    this.docEdit = !!this.plugin.settings.docEditLayout; // edit in the Final pane instead of the unit textarea
    this.cardZoom = Object.assign({}, this.plugin.settings.cardZoom || {});
    this.activePane = "editor";   // "audio" | "editor" — Tab / ` switches between them
    this.zoom = { start: 0, end: 1 };
    this.auSeeking = false;
    this.auHover = null;
    this._auRaf = null;
    this._auRestored = false;
    this.audioMarks = {};
    this.audioList = [];
    this._writingFinalMd = false;
    this._hydratingFinal = false;
    this._importFinalTimer = null;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() {
    if (this.DATA && this.DATA.title) return "Comparative Editor: " + this.DATA.title;
    return this.file ? this.file.basename : "Comparative Editor";
  }
  getIcon() { return "columns"; }

  T(k) {
    const lang = (this.plugin.settings.uiLang === "ar") ? "ar" : "en";
    return I18N[lang][k];
  }
  MNAME(m) {
    const lang = (this.plugin.settings.uiLang === "ar") ? "ar" : "en";
    return I18N[lang].modelName[m] || m;
  }
  activeModels() {
    return (this.DATA && this.DATA.models) ? this.DATA.models : [];
  }

  async onOpen() {
    this.buildShell();
    this.registerEvent(this.app.vault.on("modify", file => {
      if (!file || this._writingFinalMd || this._hydratingFinal) return;
      if (!this.DATA) return;
      if (file.path !== this.getFinalNotePath()) return;
      clearTimeout(this._importFinalTimer);
      this._importFinalTimer = setTimeout(() => {
        this._importFinalTimer = null;
        this.hydrateFromFinalNote({ fromWatch: true });
      }, 280);
    }));
  }

  async onClose() {
    if (this._importFinalTimer) { clearTimeout(this._importFinalTimer); this._importFinalTimer = null; }
    if (this._docPaneKey) { document.removeEventListener("keydown", this._docPaneKey, true); this._docPaneKey = null; }
    this.teardownAudio();
    this.flushTypingUI();
    if (this.typingSaveTimer) {
      clearTimeout(this.typingSaveTimer);
      this.typingSaveTimer = null;
      this.requestSave();
    }
    if (this.navSaveTimer) {
      clearTimeout(this.navSaveTimer);
      this.navSaveTimer = null;
      this.requestSave();
    }
    if (this.finalSyncTimer) {
      clearTimeout(this.finalSyncTimer);
      this.finalSyncTimer = null;
      if (this.plugin.settings.autoSyncFinalMd) await this.writeFinalMdNow();
    }
    if (this.selbarEl) { this.selbarEl.remove(); this.selbarEl = null; }
    if (this._docMouseDown) document.removeEventListener("mousedown", this._docMouseDown);
    if (this._docSelChange) document.removeEventListener("selectionchange", this._docSelChange);
    if (this._edResizeObs) { this._edResizeObs.disconnect(); this._edResizeObs = null; }
  }

  /* TextFileView serialization — Obsidian calls getViewData() on requestSave() */
  getViewData() {
    if (!this.project || !this.project.docs) return this.data || "{}";
    const rootStyle = this.rootEl ? this.rootEl.style : null;
    const obj = {
      v: 1,
      kind: "lexreview-project",
      chapterStem: this.project.chapterStem || (this.file ? this.file.basename : "chapter"),
      finalPath: this.getFinalNotePath(),
      docs: this.project.docs,
      choice: this.choice,
      edits: this.edits,
      confirmed: this.confirmed,
      pending: this.pending,
      cur: this.curLoaded || this.curKey,
      title: this.DATA ? this.DATA.title : "",
      edw: (rootStyle && rootStyle.getPropertyValue("--lr-edw").trim()) || this.project.edw || "42%",
      edh: (rootStyle && rootStyle.getPropertyValue("--lr-edh").trim()) || this.project.edh || "56%",
      varsH: (rootStyle && rootStyle.getPropertyValue("--lr-vars-maxh").trim()) || this.project.varsH || "",
      audioPath: (this.audio && this.audio.path) || this.project.audioPath || "",
      audioOpen: !!this.audioOpen,
      audioBig: !!this.audioBig,
      audioMarks: this.audioMarks || {},
      audioTime: (this.audio && this.audio.el && !this.audio.el.paused) ? this.audio.el.currentTime : (this.project.audioTime || 0)
    };
    return JSON.stringify(obj, null, 1);
  }

  setViewData(data, clear) {
    if (clear) {
      this.hist = {};
      this.curLoaded = null;
    }
    let o;
    try { o = JSON.parse(data); }
    catch (e) { new Notice("Invalid .lexreview JSON file"); return; }
    normalizeProjectData(o);
    if (!o || !o.docs || !o.docs[BASE]) {
      new Notice("Comparative Editor: this chapter has no base.md text");
      return;
    }
    this.project = o;
    this.choice = o.choice || {};
    this.edits = o.edits || {};
    this.confirmed = o.confirmed || {};
    this.pending = o.pending || {};
    this.curKey = o.cur || null;
    this.audioMarks = o.audioMarks || {};
    /* text-only is a workspace preference (small screens): if you turned the audio
       area off, opening another chapter must not bring it back */
    if (o.audioOpen !== undefined && this.plugin.settings.audioDockOpen !== false) this.audioOpen = !!o.audioOpen;
    if (o.audioBig !== undefined) this.audioBig = !!o.audioBig;
    if (this.rootEl) {
      if (o.edw) this.rootEl.style.setProperty("--lr-edw", o.edw);
      if (o.edh) this.rootEl.style.setProperty("--lr-edh", o.edh);
      if (o.varsH) this.rootEl.style.setProperty("--lr-vars-maxh", o.varsH);
      else this.rootEl.style.removeProperty("--lr-vars-maxh");
      this.rootEl.classList.toggle("lr-audioClosed", !this.audioOpen);
      this.rootEl.classList.toggle("lr-audioBig", !!this.audioBig);
      this.rootEl.classList.toggle("lr-docEdit", !!this.docEdit);
    }
    this.rebuildWorkspace();
    // Auto-detect any added/removed/updated variant or English files in the chapter folder
    // Then hydrate _FINAL.md (seed from BASE on first open; load existing note afterwards).
    this.autoSyncFolderOnOpen().then(() => this.hydrateFromFinalNote());
    // Audio: pick the file in this chapter folder (restores the last used position too)
    this.syncAudioForFolder();
  }

  clear() {
    this.choice = {};
    this.edits = {};
    this.confirmed = {};
    this.pending = {};
    this.hist = {};
  }

  getFinalNotePath() {
    if (!this.file) return (this.project && this.project.finalPath) || "FINAL.md";
    const folderPath = this.file.parent ? this.file.parent.path : "";
    const stem = (this.project && this.project.chapterStem) || this.file.basename;
    const suffix = this.plugin.settings.finalSuffix || "_FINAL.md";
    const fname = stem + (suffix.endsWith(".md") ? suffix : suffix + ".md");
    return normalizePath(folderPath && folderPath !== "/" ? folderPath + "/" + fname : fname);
  }

  triggerSave(fromTyping) {
    if (fromTyping) {
      clearTimeout(this.typingSaveTimer);
      this.typingSaveTimer = setTimeout(() => {
        this.typingSaveTimer = null;
        this.requestSave();
      }, 900);
      if (this.plugin.settings.autoSyncFinalMd) this.scheduleFinalMdSync(1200);
      else this.updateSyncPill();
      return;
    }
    if (this.typingSaveTimer) { clearTimeout(this.typingSaveTimer); this.typingSaveTimer = null; }
    this.requestSave(); // Obsidian's built-in debounced write to <chapter>.lexreview
    if (this.plugin.settings.autoSyncFinalMd) {
      this.scheduleFinalMdSync(450);
    } else {
      this.updateSyncPill();
    }
  }

  scheduleFinalMdSync(delayMs) {
    if (!this.DATA) return;
    this.syncStatus = "saving";
    this.updateSyncPill();
    clearTimeout(this.finalSyncTimer);
    this.finalSyncTimer = setTimeout(() => this.writeFinalMdNow(), delayMs || 450);
  }

  async writeFinalMdNow() {
    if (!this.DATA) return;
    const targetPath = this.getFinalNotePath();
    const content = this.finalText();
    this._writingFinalMd = true;
    try {
      const existing = this.app.vault.getAbstractFileByPath(targetPath);
      if (existing instanceof TFile) {
        const cur = await this.app.vault.read(existing);
        if (cur !== content) await this.app.vault.modify(existing, content);
      } else {
        await this.app.vault.create(targetPath, content);
      }
      this.syncStatus = "idle";
      this.updateSyncPill();
    } catch (err) {
      console.error("Comparative Editor final MD write error:", err);
      this.syncStatus = "err";
      this.updateSyncPill();
    } finally {
      this._writingFinalMd = false;
    }
  }

  async openFinalNoteInSplit() {
    await this.writeFinalMdNow();
    const targetPath = this.getFinalNotePath();
    const af = this.app.vault.getAbstractFileByPath(targetPath);
    if (af instanceof TFile) {
      const leaf = this.app.workspace.getLeaf("split");
      await leaf.openFile(af);
    }
  }

  async autoSyncFolderOnOpen() {
    if (!this.file || !this.file.parent) return;
    try {
      const res = await readFolderDocs(this.app.vault, this.file.parent, this.plugin.settings.finalSuffix);
      if (!res) return;
      const oldKeys = Object.keys(this.project.docs || {}).sort().join("|");
      const newKeys = Object.keys(res.docs).sort().join("|");
      let changed = (oldKeys !== newKeys);
      if (!changed) {
        for (const k of Object.keys(res.docs)) {
          if (this.project.docs[k] !== res.docs[k]) { changed = true; break; }
        }
      }
      if (changed) {
        this.project.docs = res.docs;
        /* If a chosen variant file was removed from the folder without a manual edit, fall back gracefully to OPUS */
        Object.keys(this.choice).forEach(uk => {
          const c = this.choice[uk];
          if (c && c !== BASE && !res.docs[c] && this.edits[uk] === undefined) delete this.choice[uk];
        });
        this.rebuildWorkspace();
        this.requestSave();
      }
    } catch (e) { console.warn("Comparative Editor folder sync skipped:", e); }
  }

  async resyncFromFolderSources() {
    if (!this.file || !this.file.parent) return;
    const res = await readFolderDocs(this.app.vault, this.file.parent, this.plugin.settings.finalSuffix);
    if (!res) {
      new Notice("Could not find base.md + variant files in " + this.file.parent.path);
      return;
    }
    this.project.docs = res.docs;
    Object.keys(this.choice).forEach(uk => {
      const c = this.choice[uk];
      if (c && c !== BASE && !res.docs[c] && this.edits[uk] === undefined) delete this.choice[uk];
    });
    this.rebuildWorkspace();
    /* keep the audio dock in step with the folder (new / removed audio file) */
    this.refreshAudioPresence();
    this.triggerSave();
    this.toast(this.T("resyncedToast"), null, 3500);
  }

  /* Re-check which audio files the chapter folder holds without interrupting playback */
  refreshAudioPresence() {
    const list = this.folderAudioFiles();
    this.audioList = list;
    if (this.refs && this.refs.auPick) this.refs.auPick.style.display = list.length > 1 ? "" : "none";
    const cur = this.audio && this.audio.path;
    if (!cur || !list.some(f => f.path === cur)) this.syncAudioForFolder();
  }

  /* ───────── Build Scoped Workspace DOM ───────── */
  buildShell() {
    const wrap = this.contentEl;
    wrap.empty();

    const root = document.createElement("div");
    root.className = "lexreview-root";
    root.tabIndex = -1; // focusable so scoped j/k shortcuts work without leaking globally
    this.rootEl = root;

    root.innerHTML =
      '<div class="lr-header">' +
        '<div class="lr-top lr-ui">' +
          '<div class="lr-r1">' +
            '<div class="lr-ttl" data-ref="titleText" dir="auto">—</div>' +
            '<div class="lr-btns">' +
              '<button data-ref="btnPrev"></button>' +
              '<button data-ref="btnNext"></button>' +
              '<button data-ref="btnSyncPill" class="lr-syncPill synced"><span class="dot"></span><span data-ref="syncTxt">—</span></button>' +
              '<button data-ref="btnFinal" class="primary"></button>' +
              '<button data-ref="btnResync"></button>' +
              '<button data-ref="btnLog"></button>' +
              '<button data-ref="btnHelp"></button>' +
              '<button data-ref="btnReset"></button>' +
              '<button data-ref="btnAudio" class="lr-audioBtn lr-modeBtn" aria-pressed="true">' +
                '<span class="lr-modeIc" data-ref="modeIc">🎧</span>' +
                '<span class="lr-modeLbl" data-ref="modeLbl">Text + audio</span>' +
              '</button>' +
              '<button data-ref="btnDocEdit" class="lr-docBtn lr-modeBtn" aria-pressed="false">' +
                '<span class="lr-modeIc" data-ref="docModeIc">✎</span>' +
                '<span class="lr-modeLbl" data-ref="docModeLbl">Unit editor</span>' +
              '</button>' +
              '<button data-ref="btnTheme" class="lr-themeBtn"></button>' +
              '<button data-ref="btnLang" class="lr-langBtn"></button>' +
            '</div>' +
          '</div>' +
          '<div class="lr-prog" data-ref="progWrap"><i data-ref="progBar"></i></div>' +
        '</div>' +
      '</div>' +

      '<div class="lr-mtabs lr-ui" data-ref="mtabs">' +
        '<button data-p="review" class="on" data-i18n="tabCompare"></button>' +
        '<button data-p="editor" data-i18n="tabEditor"></button>' +
      '</div>' +

      '<div class="lr-audio lr-ui" data-ref="audioDock">' +
        '<div class="lr-auBar">' +
          '<button data-ref="auPlay" class="lr-auPlay">▶</button>' +
          '<button data-ref="auBack" class="tiny">«</button>' +
          '<button data-ref="auFwd" class="tiny">»</button>' +
          '<select data-ref="auStep" class="lr-auSel"></select>' +
          '<input data-ref="auStepMs" class="lr-auNum" type="number" min="50" step="50">' +
          '<span data-ref="auMsUnit" class="lr-auMs">ms</span>' +
          '<span class="lr-auTime" data-ref="auTime">0:00.0 / 0:00.0</span>' +
          '<label class="lr-tg" data-ref="auSyncLbl" title=""><input type="checkbox" data-ref="auSyncCb"> <span data-i18n="auPaneSync"></span></label>' +
          '<label class="lr-tg" title=""><input type="checkbox" data-ref="auLoopCb"> <span data-i18n="auLoop"></span></label>' +
          '<select data-ref="auSpeedSel" class="lr-auSel"></select>' +
          '<span class="lr-auName" data-ref="auName"></span>' +
          '<span class="lr-auSpacer"></span>' +
          '<button data-ref="auZOut" class="tiny">−</button>' +
          '<button data-ref="auZIn" class="tiny">+</button>' +
          '<button data-ref="auZFit" class="tiny">all</button>' +
          '<button data-ref="auBig" class="tiny">⤢</button>' +
          '<button data-ref="auImport" class="tiny lr-auImportBtn">📥</button>' +
          '<button data-ref="auPick" class="tiny">⇄</button>' +
          '<button data-ref="auPaneBtn" class="tiny lr-auPaneBtn"></button>' +
          '<button data-ref="auFold" class="tiny">▾</button>' +
        '</div>' +
        '<div class="lr-auWave" data-ref="auWave">' +
          '<canvas data-ref="auCanvas"></canvas>' +
          '<div class="lr-auMsg" data-ref="auMsg"></div>' +
        '</div>' +
      '</div>' +

      '<div class="lr-split" data-ref="split">' +
        '<section class="lr-pane lr-editorPane" data-ref="editorPane">' +
          '<div class="lr-estack" data-ref="estack">' +
            '<div class="lr-editorBox">' +
              '<div class="lr-ehead lr-ui">' +
                '<span class="lab" data-i18n="editorLab"></span>' +
                '<span class="loc" data-ref="edLoc">—</span>' +
                '<span class="st" data-ref="edStatus">—</span>' +
                '<span class="lr-eact">' +
                  '<button data-ref="btnEdPlay" class="tiny lr-edPlay" title="">▶</button>' +
                  '<button data-ref="btnPrevU" class="tiny"></button>' +
                  '<button data-ref="btnPendingNext" class="tiny lr-pendingBtn"></button>' +
                  '<button data-ref="btnConfirmNext" class="tiny primary"></button>' +
                '</span>' +
              '</div>' +
              '<div class="lr-ebar lr-ui" data-ref="edBar"></div>' +
              '<div class="lr-edWrap" data-ref="edWrap">' +
                '<div class="lr-edBackdrop" data-ref="edBackdrop" aria-hidden="true" dir="auto"></div>' +
                '<textarea class="lr-ed" data-ref="ed" spellcheck="false" dir="auto"></textarea>' +
              '</div>' +
              '<div class="lr-diffpreview" data-ref="diffPrev"></div>' +
              '<div class="lr-efoot lr-ui">' +
                '<span class="d" data-ref="edStats">—</span>' +
                '<span style="width:1px;height:12px;background:var(--lr-line)"></span>' +
                '<label class="lr-tg"><input type="checkbox" data-ref="cbChar"> <span data-i18n="charDiff"></span></label>' +
                '<span class="right">' +
                  '<button data-ref="btnDiff" class="tiny" data-i18n="showDiff"></button>' +
                  '<button data-ref="btnClear" class="tiny" data-i18n="clearEdit"></button>' +
                '</span>' +
              '</div>' +
            '</div>' +
            '<div class="lr-hsplit" data-ref="hsplit"></div>' +
            '<div class="lr-finalBox">' +
              '<div class="lr-fhead lr-ui">' +
                '<span class="lr-flab" data-i18n="finalDoc"></span>' +
                '<span class="lr-fstat" data-ref="finalStat">—</span>' +
                '<span class="lr-fbtns">' +
                  '<button data-ref="btnFinalCopy" class="tiny" data-i18n="copyBtn"></button>' +
                  '<button data-ref="btnOpenMd" class="tiny" data-i18n="openFinalNote"></button>' +
                  '<button data-ref="btnFinalFull" class="tiny" data-i18n="expandBtn"></button>' +
                '</span>' +
              '</div>' +
              '<div class="lr-fbody" data-ref="finalBody" dir="auto"></div>' +
            '</div>' +
          '</div>' +
        '</section>' +

        '<div class="lr-splitter" data-ref="splitter"></div>' +

        '<section class="lr-pane lr-review" data-ref="review">' +
          '<div class="lr-subhead lr-ui">' +
            '<b data-ref="revCount">—</b>' +
            '<span style="width:1px;height:14px;background:var(--lr-line)"></span>' +
            '<label class="lr-tg"><input type="checkbox" data-ref="cbDiff" checked> <span data-i18n="wordDiffs"></span></label>' +
            '<label class="lr-tg"><input type="checkbox" data-ref="cbAll"> <span data-i18n="allCards"></span></label>' +
            '<label class="lr-tg" data-ref="lblSource" style="display:none"><input type="checkbox" data-ref="cbSource" checked> <span data-i18n="showSource"></span></label>' +
            '<span data-i18n="cardsInert" style="font-size:10.5px;color:#b3ada2"></span>' +
            '<button data-ref="btnPendingJump" class="tiny lr-pendingJump" style="display:none"></button>' +
            '<span class="lr-stat" data-ref="statText"></span>' +
          '</div>' +
          '<div data-ref="doc"></div>' +
        '</section>' +
      '</div>' +

      '<div class="lr-ov" data-ref="ov">' +
        '<div class="lr-md lr-ui">' +
          '<div class="lr-mh"><h3 data-ref="mT"></h3>' +
            '<div class="lr-btns">' +
              '<button data-ref="btnCopy" data-i18n="copyBtn"></button>' +
              '<button data-ref="btnModalOpenMd" data-i18n="openFinalNote"></button>' +
              '<button data-ref="btnClose" data-i18n="closeBtn"></button>' +
            '</div>' +
          '</div>' +
          '<div class="lr-mb"><textarea class="lr-out" data-ref="out" dir="auto" spellcheck="false"></textarea></div>' +
        '</div>' +
      '</div>' +

      '<div class="lr-toast lr-ui" data-ref="toast"></div>';

    wrap.appendChild(root);

    // Floating selection bar attached to document.body for viewport-accurate positioning
    const sb = document.createElement("div");
    sb.className = "lexreview-selbar";
    sb.innerHTML =
      '<button data-ref="selDiffRep" class="diffRep" style="display:none"></button>' +
      '<button data-ref="selCopy"></button>' +
      '<button data-ref="selSwap"></button>' +
      '<button data-ref="selIns"></button>';
    document.body.appendChild(sb);
    this.selbarEl = sb;

    this.refs = {};
    root.querySelectorAll("[data-ref]").forEach(el => { this.refs[el.dataset.ref] = el; });
    sb.querySelectorAll("[data-ref]").forEach(el => { this.refs[el.dataset.ref] = el; });
    if (this.refs.cbDiff) this.refs.cbDiff.checked = !!this.diffOn;

    this.wireEvents();
    this.wireAudio();
    this.applyUILang();
    this.setDocEdit(this.docEdit, false);
  }

  effText(k) {
    if (this.edits[k] !== undefined) return this.edits[k];
    const c = this.choice[k];
    if (c && c !== BASE && this.U[k] && this.U[k].v[c]) return this.U[k].v[c];
    return this.U[k] ? this.U[k].base : "";
  }
  isReviewed(k) { return !!(this.edits[k] !== undefined || this.choice[k]); }
  isModified(k) { return !!(this.U[k] && this.effText(k) !== this.U[k].base); }
  isConfirmed(k) { return !!this.confirmed[k]; }
  isPending(k) { return !!this.pending[k] && !this.confirmed[k]; }
  statusCounts() { let conf=0, pend=0, ed=0; for (const k of this.ORDER) { if (this.isConfirmed(k)) conf++; else if (this.isPending(k)) pend++; if (this.isModified(k)) ed++; } return { conf, pend, ed }; }
  setStatus(k, st) { if (!this.U[k]) return; if (st === "confirmed") { this.confirmed[k]=true; delete this.pending[k]; } else if (st === "pending") { this.pending[k]=true; delete this.confirmed[k]; } else { delete this.confirmed[k]; delete this.pending[k]; } this.paintUnit(k); this.paintFinalMarks(k); this.updateProgressStats(); this.updateFinalStat(); }
  firstPendingKey() { return this.ORDER.find(k => this.isPending(k)) || null; }
  jumpToPending() { const k=this.firstPendingKey(); if (!k) { this.toast(this.T("noPendingToast") || "No pending units"); return; } this.setFocus(k,{force:true}); this.toast(this.T("firstPendingToast")); }
  advanceAfter(k) { const i=this.ORDER.indexOf(k); if (i>=0 && i<this.ORDER.length-1) { this.setFocus(this.ORDER[i+1],{force:true}); return true; } return false; }
  handleDocAdvancePointer(e) {
    if (!this.docEdit) return;
    const sp = e.target && e.target.closest && e.target.closest(".lr-fu");
    if (!sp) return;
    if (e.button === 1) { e.preventDefault(); e.stopPropagation(); }
    const k = sp.dataset.key;
    const cur = this.curLoaded || this.curKey;
    if (!k || !cur) return;
    const iCur = this.ORDER.indexOf(cur), iTgt = this.ORDER.indexOf(k);
    if (iTgt < 0 || iCur < 0) return;
    /* middle-click on the current sentence: Not sure & Next */
    if (e.button === 1 && k === cur) {
      e.preventDefault();
      e.stopPropagation();
      this.pendingAndNext();
      return;
    }
    /* only advancing (a later sentence) confirms / pends the one you were on */
    if (iTgt <= iCur) return;
    if (e.button === 0) {
      this.flushTypingUI();
      this.setStatus(cur, "confirmed");
      this.triggerSave();
      return;
    }
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      this.flushTypingUI();
      this.setStatus(cur, "pending");
      this.triggerSave();
      this.setFocus(k, { force: true, keepCaret: true });
    }
  }
  confirmAndNext() { const k=this.curLoaded||this.curKey; if(!k) return; this.flushTypingUI(); this.setStatus(k,"confirmed"); this.triggerSave(); if (this.advanceAfter(k)) return; const p=this.firstPendingKey(); if (p && p!==k) { this.toast(this.T("pendingRemainToast")(this.statusCounts().pend)); this.setFocus(p,{force:true}); } else this.toast(this.T("allConfirmedToast")); }
  pendingAndNext() { const k=this.curLoaded||this.curKey; if(!k) return; this.flushTypingUI(); this.setStatus(k,"pending"); this.triggerSave(); this.toast(this.T("markedPendingToast")); if (this.advanceAfter(k)) return; const p=this.firstPendingKey(); if (p && p!==k) this.setFocus(p,{force:true}); }
  isUnitOpen(k) {
    if (k === this.curKey) return true;
    return this.showAll ? !this.foldedKeys.has(k) : this.peekKeys.has(k);
  }
  toggleUnitPeek(k) {
    if (!this.U[k] || k === this.curKey) return;
    if (this.showAll) {
      if (this.foldedKeys.has(k)) this.foldedKeys.delete(k);
      else this.foldedKeys.add(k);
    } else {
      if (this.peekKeys.has(k)) this.peekKeys.delete(k);
      else this.peekKeys.add(k);
    }
    this.paintUnit(k);
  }

  rebuildWorkspace() {
    if (!this.project || !this.rootEl) return;
    this.peekKeys.clear();
    this.foldedKeys.clear();
    this.DATA = buildData(this.project.docs, k => this.T(k));
    this.U = {};
    this.ORDER = [];
    this.PAR = {};
    this.refs.titleText.textContent = this.DATA.title;
    if (this.refs.lblSource) this.refs.lblSource.style.display = this.DATA.hasSource ? "" : "none";
    this.DATA.paras.forEach(p => p.units.forEach(u => {
      const k = "p" + p.p + "-u" + u.i;
      this.U[k] = u;
      this.PAR[k] = p.p;
      this.ORDER.push(k);
    }));

    this.buildReviewDOM();
    this.renderFinal();
    this.paintAll();
    const startKey = (this.curKey && this.U[this.curKey]) ? this.curKey : this.ORDER[0];
    if (startKey) this.setFocus(startKey, { force: true, noScroll: true });
    this.updateSyncPill();
    this.app.workspace.requestSaveLayout();
  }

  cardZoomKey(card) {
    if (!card) return "";
    if (card.dataset && card.dataset.src) return "ORIGINAL";
    return (card.dataset && card.dataset.m) || "";
  }
  getCardZoom(key) {
    const z = Number(this.cardZoom && this.cardZoom[key]);
    return (z > 0) ? z : 1;
  }
  cardZoomBtnsHTML() {
    return '<span class="lr-zoom">' +
      '<button type="button" class="lr-zoomBtn" data-zoom="-1" title="' + esc(this.T("cardZoomOut")) + '">−</button>' +
      '<button type="button" class="lr-zoomBtn" data-zoom="1" title="' + esc(this.T("cardZoomIn")) + '">+</button>' +
      '</span>';
  }
  nudgeCardZoom(key, dir) {
    if (!key) return;
    const next = Math.round((this.getCardZoom(key) + dir * 0.15) * 100) / 100;
    const z = Math.max(0.8, Math.min(2.4, next));
    if (!this.cardZoom) this.cardZoom = {};
    if (Math.abs(z - 1) < 0.001) delete this.cardZoom[key];
    else this.cardZoom[key] = z;
    this.applyCardZoom(key);
    this.plugin.settings.cardZoom = Object.assign({}, this.cardZoom);
    this.plugin.saveSettings();
  }
  applyCardZoom(key) {
    if (!key || !this.rootEl) return;
    const z = this.getCardZoom(key);
    const nodes = key === "ORIGINAL"
      ? this.rootEl.querySelectorAll(".lr-var.lr-srcRef")
      : this.rootEl.querySelectorAll('.lr-var[data-m="' + key.replace(/"/g, "") + '"]');
    nodes.forEach(card => {
      card.style.setProperty("--lr-card-zoom", String(z));
      const minus = card.querySelector('.lr-zoomBtn[data-zoom="-1"]');
      const plus = card.querySelector('.lr-zoomBtn[data-zoom="1"]');
      if (minus) minus.disabled = z <= 0.8 + 1e-6;
      if (plus) plus.disabled = z >= 2.4 - 1e-6;
    });
  }
  applyAllCardZooms() {
    const keys = new Set(["ORIGINAL"].concat(this.activeModels()));
    Object.keys(this.cardZoom || {}).forEach(k => keys.add(k));
    keys.forEach(k => this.applyCardZoom(k));
  }

  buildReviewDOM() {
    const docEl = this.refs.doc;
    docEl.innerHTML = "";
    this.unitEls = {};
    this.DATA.paras.forEach(p => {
      const sec = document.createElement("section");
      sec.className = "lr-para";
      sec.dataset.para = String(p.p);
      sec.innerHTML =
        '<div class="lr-ph">' +
          '<b class="phTitle">' + this.T("paraHead")(p.p) + '</b>' +
          '<span class="phUnits">' + this.T("unitCount")(p.units.length) + '</span>' +
          '<span style="margin-inline-start:auto;display:flex;gap:5px;align-items:center">' +
            '<span class="phAdopt" style="font-size:10px;color:#b3ada2">' + this.T("adoptParaFrom") + '</span>' +
            this.activeModels().map(m => '<button class="bulk tiny" data-m="' + esc(m) + '" style="color:' + modelColor(m) + ';border-color:' + modelColor(m) + '66">' + esc(m) + '</button>').join("") +
          '</span>' +
        '</div>';

      p.units.forEach(u => {
        const k = "p" + p.p + "-u" + u.i;
        const el = document.createElement("div");
        el.className = "lr-unit" + (this.showAll ? " open" : "");
        el.dataset.key = k;

        const ms = this.activeModels();
        const cards = ms.filter(m => u.v[m]).map(m => {
          const others = ms.filter(x => x !== m && u.v[x]);
          const agree = others.length ? Math.max(...others.map(x => u.pair[[m, x].sort().join("_")] ?? u.pair[x + "_" + m] ?? 0)) : 0;
          return { m, text: u.v[m], sim: u.sim[m], agree };
        }).sort((a, b) => b.sim - a.sim);

        el.innerHTML =
          '<div class="lr-num">' +
            '<button type="button" class="lr-peekBtn" aria-expanded="false" title="' + esc(this.T("unfoldCardTip")) + '">' +
              '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 2.4L7.9 6l-3.7 3.6"/></svg>' +
            '</button>' +
            '<span class="lr-numTxt">' + (u.i + 1) + '</span>' +
          '</div>' +
          '<div>' +
            '<div class="lr-srcSlot"></div>' +
            '<div class="lr-chips"><span class="lr-uBadge"></span></div>' +
            '<div class="lr-cards"><div class="lr-varsScroll"></div><div class="lr-varsResize" title="' + esc(this.T("resizeCardTip")) + '"></div></div>' +
          '</div>';

        if (u.src) {
          const srcSlot = el.querySelector(".lr-srcSlot");
          const d = document.createElement("div");
          d.className = "lr-var lr-srcRef"; d.dataset.src = "1";
          d.style.display = this.showSource ? "" : "none";
          d.innerHTML =
            '<div class="lr-vh"><span class="lr-mn srcLab">' + this.T("sourceCardName") + '</span>' +
              '<span class="lr-pill srcPill">' + this.T("sourceCardPill") + '</span>' +
              '<span class="lr-act"></span>' +
              this.cardZoomBtnsHTML() +
              '<button class="lr-cpy" title="' + this.T("copyFullTitle") + '">' + this.T("copyBtn") + '</button>' +
            '</div>' +
            '<p class="lr-vt" dir="auto">' + esc(u.src) + '</p>';
          d.__text = u.src;
          srcSlot.appendChild(d);
        }

        const chips = el.querySelector(".lr-chips");
        cards.forEach(c => {
          const s = document.createElement("span");
          s.className = "lr-chip"; s.dataset.m = c.m; s.style.color = modelColor(c.m);
          s.innerHTML = "<span>" + c.m + " " + Math.round(c.sim * 100) + "%</span>";
          s.title = this.T("simTooltip")(c.m);
          chips.appendChild(s);
        });
        ms.filter(m => !u.v[m]).forEach(m => {
          const s = document.createElement("span");
          s.className = "lr-chip none"; s.textContent = m + " —";
          s.title = this.T("noMatchTip");
          chips.appendChild(s);
        });

        const varsScroll = el.querySelector(".lr-varsScroll");
        cards.forEach(c => {
          const d = document.createElement("div");
          d.className = "lr-var"; d.dataset.m = c.m; d.style.setProperty("--mc", modelColor(c.m));
          const pct = Math.round(c.sim * 100), apct = Math.round(c.agree * 100);
          d.innerHTML =
            '<div class="lr-vh"><span class="lr-mn">' + c.m + '</span>' +
              '<span class="lr-pill simPill' + (c.sim >= 0.75 ? " near" : "") + '" data-pct="' + pct + '">' + this.T("simPill")(pct) + '</span>' +
              (c.agree >= 0.55 ? '<span class="lr-pill agree agreePill" data-pct="' + apct + '">' + this.T("agreePill")(apct) + '</span>' : '') +
              '<span class="lr-act"></span>' +
              this.cardZoomBtnsHTML() +
              '<button class="lr-cpy" title="' + this.T("copyFullTitle") + '">' + this.T("copyBtn") + '</button>' +
            '</div>' +
            '<p class="lr-vt" dir="auto"><span class="same">' + esc(c.text) + '</span></p>';
          d.__text = c.text;
          varsScroll.appendChild(d);
        });
        ms.filter(m => !u.v[m]).forEach(m => {
          const d = document.createElement("div");
          d.className = "lr-var lr-absent"; d.style.setProperty("--mc", modelColor(m));
          d.innerHTML = '<div class="lr-vh"><span class="lr-mn">' + m + '</span><span class="absMsg" style="font-size:10px;color:var(--lr-faint)">' + this.T("absentNote") + '</span></div>';
          varsScroll.appendChild(d);
        });

        /* per-unit audio timestamp chip */
        chips.insertAdjacentHTML("beforeend", this.audioMarkChipHTML(k));

        this.unitEls[k] = el;
        sec.appendChild(el);
      });
      docEl.appendChild(sec);
    });
    this.applyAllCardZooms();
  }

  paintUnit(k) {
    const el = this.unitEls[k] || this.rootEl.querySelector('.lr-unit[data-key="' + k + '"]');
    if (!el) return;
    const u = this.U[k], t = this.effText(k), c = this.choice[k], ed = this.edits[k] !== undefined;
    const badgeBox = el.querySelector(".lr-uBadge");
    if (badgeBox) {
      let badge = "";
      if (this.isConfirmed(k)) badge = '<span class="lr-src lr-confirmedBadge" style="margin-inline-start:0">' + this.T("confirmedBadge") + '</span>';
      else if (this.isPending(k)) badge = '<span class="lr-src lr-pendingBadge" style="margin-inline-start:0">' + this.T("pendingBadge") + '</span>';
      else if (ed) badge = '<span class="lr-src edit" style="margin-inline-start:0">' + this.T("editedBadge") + '</span>';
      else if (c && c !== BASE) badge = '<span class="lr-src" style="margin-inline-start:0;background:' + modelColor(c) + '">' + esc(c) + '</span>';
      else if (c === BASE) badge = '<span class="lr-src" style="margin-inline-start:0;background:#94a3b8">' + this.T("baseOkBadge") + '</span>';
      if (badgeBox.__lastHTML !== badge) {
        badgeBox.__lastHTML = badge;
        badgeBox.innerHTML = badge;
      }
      badgeBox.style.display = badge ? "inline-flex" : "none";
    }

    el.querySelectorAll(".lr-chip[data-m]").forEach(ch => {
      const m = ch.dataset.m;
      ch.classList.toggle("sel", (c === m && !ed) || (ed && this.edits[k] === u.v[m]));
    });
    const isOpen = this.isUnitOpen(k);
    el.classList.toggle("open", k !== this.curKey && isOpen);
    el.classList.toggle("peek", !this.showAll && k !== this.curKey && this.peekKeys.has(k));
    const pb = el.querySelector(".lr-peekBtn");
    if (pb) {
      pb.classList.toggle("on", isOpen);
      pb.setAttribute("aria-expanded", isOpen ? "true" : "false");
      pb.title = isOpen ? this.T("foldCardTip") : this.T("unfoldCardTip");
    }
    const cardsVisible = isOpen;
    el.querySelectorAll(".lr-var[data-m]").forEach(v => {
      const m = v.dataset.m;
      v.classList.toggle("sel", c === m && !ed);
      const act = v.querySelector(".lr-act");
      if (act) act.textContent = (c === m && !ed) ? this.T("loadedInEditor") : "";
      if (!cardsVisible) return;
      const vtEl = v.querySelector(".lr-vt");
      const paintSig = (this.diffOn ? (this.charMode ? "C:" : "W:") + t : "P") + "\0" + v.__text;
      if (vtEl.__paintedKey !== paintSig) {
        vtEl.__paintedKey = paintSig;
        vtEl.__baseText = this.diffOn ? t : null;
        vtEl.innerHTML = this.diffOn
          ? markupTracked(t, v.__text, this.charMode ? "char" : "word")
          : '<span class="same">' + esc(v.__text) + '</span>';
      } else {
        vtEl.__baseText = this.diffOn ? t : null;
      }
    });
    el.classList.toggle("reviewed", this.isReviewed(k));
    el.classList.toggle("confirmed", this.isConfirmed(k));
    el.classList.toggle("pending", this.isPending(k));
  }

  updateProgressStats() {
    if (!this.DATA || !this.ORDER.length) return;
    const { conf, pend, ed: edCount } = this.statusCounts();
    const ck = (this.curKey && this.U[this.curKey]) ? this.curKey : this.ORDER[0];
    const pos = Math.max(0, this.ORDER.indexOf(ck)) + 1, tot = this.ORDER.length;
    this.refs.progBar.style.width = (conf / tot * 100) + "%";
    if (this.refs.progWrap) this.refs.progWrap.title = this.T("progTip")(conf, tot, pend, edCount);
    this.refs.statText.textContent = this.T("statReviewed")(conf, tot, pend, edCount, pos);
    if (this.refs.btnPendingJump) { this.refs.btnPendingJump.style.display = pend ? "" : "none"; this.refs.btnPendingJump.textContent = this.T("pendingJump")(pend); this.refs.btnPendingJump.title = this.T("pendingJumpTip"); }
    const pp = this.DATA.paras.find(p => p.p === this.PAR[ck]);
    this.refs.revCount.textContent = this.T("revCount")(this.PAR[ck], this.U[ck].i + 1, pp.units.length);
  }

  paintAll() {
    if (!this.DATA || !this.ORDER.length) return;
    this.ORDER.forEach(k => this.paintUnit(k));
    this.updateProgressStats();
  }

  setFocus(k, opts) {
    this.flushTypingUI();
    opts = opts || {};
    if (!this.U[k]) return;
    if (this.peekKeys.has(k)) this.peekKeys.delete(k);
    if (this.foldedKeys.has(k)) this.foldedKeys.delete(k);
    const prev = this.curKey;
    this.curKey = k;
    if (prev && prev !== k && this.unitEls[prev]) this.unitEls[prev].classList.remove("focus");
    else this.rootEl.querySelectorAll(".lr-unit.focus").forEach(e => { if (e.dataset.key !== k) e.classList.remove("focus"); });
    const el = this.unitEls[k] || this.rootEl.querySelector('.lr-unit[data-key="' + k + '"]');
    if (el) {
      el.classList.add("focus");
      if (!opts.noScroll) el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    if (prev !== k || opts.force || opts.text !== undefined) this.loadEditor(k, opts.text);
    if (prev && prev !== k) {
      this.paintUnit(prev);
      if (!opts.noSave) {
        clearTimeout(this.navSaveTimer);
        this.navSaveTimer = setTimeout(() => {
          this.navSaveTimer = null;
          this.requestSave();
        }, 450);
      }
    }
    this.paintUnit(k);
    this.updateProgressStats();
    this.paintFinalMarks(k);
    this.updateFinalStat();
    this.scrollFinalTo(k);
    if (this.docEdit && !opts.keepCaret) this.focusFinalUnit(k);
  }

  /* ───────── Editor + Undo + Live Final Document ───────── */
  histPush(k, val, coalesce) {
    let h = this.hist[k];
    if (!h) { this.hist[k] = { a: [val], i: 0, t: 0 }; return; }
    if (h.a[h.i] === val) return;
    const now = Date.now();
    if (coalesce && (now - (h.t || 0)) < 900 && h.i === h.a.length - 1) h.a[h.i] = val;
    else {
      h.a = h.a.slice(0, h.i + 1);
      h.a.push(val);
      if (h.a.length > 80) h.a.shift();
      h.i = h.a.length - 1;
    }
    h.t = now;
  }

  syncEdPin() {
    const ed = this.refs && this.refs.ed, bd = this.refs && this.refs.edBackdrop;
    if (!ed || !bd) return;
    const val = ed.value || "";
    const s = Math.max(0, Math.min(this.edSel.s || 0, val.length));
    const e = Math.max(s, Math.min(this.edSel.e || 0, val.length));
    const hasPin = e > s;
    if (!hasPin || document.activeElement === ed) {
      bd.style.display = "none";
      return;
    }
    const cs = getComputedStyle(ed);
    bd.style.fontFamily = cs.fontFamily;
    bd.style.fontSize = cs.fontSize;
    bd.style.fontWeight = cs.fontWeight;
    bd.style.lineHeight = cs.lineHeight;
    bd.style.letterSpacing = cs.letterSpacing;
    bd.style.padding = cs.padding;
    bd.style.width = ed.clientWidth + "px";
    bd.style.height = ed.clientHeight + "px";
    bd.innerHTML = esc(val.slice(0, s)) +
      '<mark class="edPin">' + esc(val.slice(s, e)) + '</mark>' +
      esc(val.slice(e)) + (val.endsWith("\n") ? " " : "");
    bd.style.display = "block";
    bd.scrollTop = ed.scrollTop;
  }

  loadEditor(k, text) {
    const t = text !== undefined ? text : this.effText(k);
    this.curLoaded = k;
    this.edSel = { s: 0, e: 0 };
    this.refs.ed.value = t;
    this.syncEdPin();
    if (!this.hist[k]) this.hist[k] = { a: [t], i: 0, t: 0 };
    else this.histPush(k, t, false);
    this.updateEdHeader();
    this.updateStats();
    this.renderDiffPreview();
    this.refs.ed.scrollTop = 0;
    if (!this.docEdit) {
      const wrap = this.refs.edWrap || this.refs.ed;
      wrap.classList.remove("flash");
      void wrap.offsetWidth;
      wrap.classList.add("flash");
    } else {
      const sp = this.finalMap[k];
      if (sp) {
        if (sp.textContent !== t) sp.textContent = t;
        sp.classList.remove("flash");
        void sp.offsetWidth;
        sp.classList.add("flash");
      }
    }
    this.buildEdBar(k);
    this.updateFinalUnit(k);
    this.paintFinalMarks();
    this.scrollFinalTo(k);
    this.updateFinalStat();
  }

  updateEdHeader() {
    const k = this.curLoaded; if (!k || !this.U[k]) return;
    const u = this.U[k], p = this.PAR[k];
    this.refs.edLoc.textContent = this.T("edLoc")(p, u.i + 1, this.ORDER.indexOf(k) + 1, this.ORDER.length);
    const dirty = this.edits[k] !== undefined && this.edits[k] !== u.base;
    this._lastDirty = dirty;
    this.refs.edStatus.textContent = dirty ? this.T("edDirty") : this.T("edSaved");
    this.refs.edStatus.classList.toggle("dirty", dirty);
  }

  buildEdBar(k) {
    const u = this.U[k], bar = this.refs.edBar;
    if (!u) { bar.innerHTML = ""; return; }
    const opts = [{ m: BASE, t: this.MNAME(BASE), c: "#64748b" }]
      .concat(this.activeModels().filter(m => u.v[m]).map(m => ({ m, t: m, c: modelColor(m) })));
    bar.innerHTML = "";
    opts.forEach(o => {
      const b = document.createElement("button");
      b.className = "tiny";
      b.textContent = this.T("loadModel")(o.t);
      b.style.color = o.c;
      b.style.borderColor = o.c + "66";
      b.onclick = () => {
        const hadEdit = this.edits[k] !== undefined;
        this.choice[k] = o.m;
        delete this.edits[k];
        this.triggerSave();
        this.loadEditor(k, o.m === BASE ? u.base : u.v[o.m]);
        this.setFocus(k, { noScroll: true });
        this.paintUnit(k);
        this.paintAll();
        if (hadEdit) this.toast(this.T("loadedKeptUndo")(o.t), { label: this.T("revertAction"), fn: () => this.undoText() });
        else this.toast(this.T("loadedToast")(o.t));
      };
      bar.appendChild(b);
    });
    const sp = document.createElement("span"); sp.className = "sep"; bar.appendChild(sp);
    const hint = document.createElement("span");
    hint.style.cssText = "font-size:10.5px;color:var(--lr-faint);align-self:center";
    hint.textContent = this.T("loadHint");
    bar.appendChild(hint);
  }

  commitEditUI(k) {
    if (!k || !this.U[k]) return;
    if (k === this.curLoaded) {
      this.updateEdHeader();
      this.updateStats();
      this.renderDiffPreview();
    }
    this.paintUnit(k);
    this.updateProgressStats();
    this.updateFinalUnit(k);
    this.paintFinalMarks(k);
    this.updateFinalStat();
  }

  flushTypingUI() {
    if (this.typingUiTimer) {
      clearTimeout(this.typingUiTimer);
      this.typingUiTimer = null;
    }
    if (this._pendingUiKey) {
      const k = this._pendingUiKey;
      this._pendingUiKey = null;
      this.commitEditUI(k);
    }
  }

  applyEdit(k, val, manualTyping) {
    const u = this.U[k];
    /* Confirmed stays confirmed until Not sure — clicking or typing must not drop progress. */
    if (val === u.base) delete this.edits[k];
    else if (this.choice[k] && this.choice[k] !== BASE && val === u.v[this.choice[k]]) delete this.edits[k];
    else this.edits[k] = val;

    if (manualTyping) {
      const dirty = this.edits[k] !== undefined && this.edits[k] !== u.base;
      if (this._lastDirty !== dirty) {
        this._lastDirty = dirty;
        this.refs.edStatus.textContent = dirty ? this.T("edDirty") : this.T("edSaved");
        this.refs.edStatus.classList.toggle("dirty", dirty);
      }
      this._pendingUiKey = k;
      clearTimeout(this.typingUiTimer);
      this.typingUiTimer = setTimeout(() => this.flushTypingUI(), 140);
      this.triggerSave(true);
      return;
    }

    if (this.typingUiTimer) { clearTimeout(this.typingUiTimer); this.typingUiTimer = null; }
    this._pendingUiKey = null;
    this._lastDirty = undefined;
    this.commitEditUI(k);
    this.triggerSave(false);
  }

  undoText() {
    this.flushTypingUI();
    const k = this.curLoaded; if (!k) return;
    const h = this.hist[k];
    if (!h || h.i <= 0) { this.toast(this.T("noOlderUndo")); return; }
    h.i--; h.t = 0;
    this.programmatic = true;
    this.refs.ed.value = h.a[h.i];
    const spU = this.finalMap[k];
    if (spU && spU.textContent !== h.a[h.i]) spU.textContent = h.a[h.i];
    this.applyEdit(k, h.a[h.i], false);
    this.programmatic = false;
    if (this.docEdit) this.focusFinalUnit(k);
    else {
      this.refs.ed.focus();
      try { const p = this.refs.ed.value.length; this.refs.ed.setSelectionRange(p, p); this.edSel = { s: p, e: p }; } catch (e) {}
    }
    this.syncEdPin();
    this.toast(this.T("undoStep")(h.i + 1, h.a.length));
  }

  redoText() {
    this.flushTypingUI();
    const k = this.curLoaded, h = this.hist[k];
    if (!h || h.i >= h.a.length - 1) { this.toast(this.T("noRedo")); return; }
    h.i++;
    this.programmatic = true;
    this.refs.ed.value = h.a[h.i];
    const spR = this.finalMap[k];
    if (spR && spR.textContent !== h.a[h.i]) spR.textContent = h.a[h.i];
    this.applyEdit(k, h.a[h.i], false);
    this.programmatic = false;
    if (this.docEdit) this.focusFinalUnit(k);
    else {
      this.refs.ed.focus();
      try { const p = this.refs.ed.value.length; this.edSel = { s: p, e: p }; } catch (e) {}
    }
    this.syncEdPin();
    this.toast(this.T("redoToast"));
  }

  updateStats() {
    const k = this.curLoaded; if (!k || !this.U[k]) return;
    const u = this.U[k], t = this.refs.ed.value;
    const w = words(t).length, ch = t.replace(/\s/g, "").length;
    const st = diffStats(u.base, t, "word");
    this.refs.edStats.innerHTML = this.T("edStatsHTML")(w, ch, st.plus, st.minus, st.same);
  }

  renderDiffPreview() {
    const box = this.refs.diffPrev;
    box.classList.toggle("on", this.diffPrevOn);
    if (!this.diffPrevOn || !this.curLoaded || !this.U[this.curLoaded]) return;
    const u = this.U[this.curLoaded], t = this.refs.ed.value;
    box.innerHTML = '<div class="hdr">' + this.T("diffHdr")(this.charMode) + '</div>' +
      '<div dir="auto">' + markup(u.base, t, this.charMode ? "char" : "word") + '</div>';
  }

  goNext() {
    const i = this.ORDER.indexOf(this.curLoaded);
    if (i < this.ORDER.length - 1) this.setFocus(this.ORDER[i + 1], { force: true });
    else this.toast(this.T("atLastUnit"));
  }
  goPrev() {
    const i = this.ORDER.indexOf(this.curLoaded);
    if (i > 0) this.setFocus(this.ORDER[i - 1], { force: true });
  }


  adoptImportedText(k, val) {
    const u = this.U[k];
    if (!u) return false;
    if (this.effText(k) === val) return false;
    if (val === u.base) delete this.edits[k];
    else if (this.choice[k] && this.choice[k] !== BASE && val === u.v[this.choice[k]]) delete this.edits[k];
    else this.edits[k] = val;
    return true;
  }

  importFinalDocument(raw) {
    if (!this.DATA || !this.ORDER.length) return false;
    let fileParas = parseParagraphs(raw);
    if (!fileParas.length) return false;

    if (this.DATA.docTitle && fileParas.length) {
      const first = fileParas[0];
      const looksTitle = headingLevel(first) > 0 || (toks(first).length <= 14 && !SENT_END_RE.test(first));
      const likeTitle = simRatio(first, this.DATA.docTitle) >= 0.45;
      if (looksTitle || likeTitle) fileParas = fileParas.slice(1);
    }
    if (!fileParas.length) return false;

    const baseParaTexts = this.DATA.paras.map(p => p.units.map(u => u.base).join(" "));
    const baseParaSents = this.DATA.paras.map(p => p.units.map(u => u.base));
    const aligned = alignParasToBaseSents(baseParaTexts, baseParaSents, fileParas, false);

    const savedEdits = Object.assign({}, this.edits);
    const savedConfirmed = Object.assign({}, this.confirmed);
    const savedPending = Object.assign({}, this.pending);

    let changed = false;
    this.DATA.paras.forEach((p, pi) => {
      const sents = aligned.sentsByPara[pi] || [];
      const unitTexts = p.units.map(u => u.base);
      const assigned = assignSentencesToUnits(unitTexts, sents);
      p.units.forEach((u, ui) => {
        const k = "p" + p.p + "-u" + u.i;
        const val = assigned[ui] && assigned[ui].length ? assigned[ui].join(" ") : "";
        if (this.adoptImportedText(k, val)) changed = true;
      });
    });

    if (!changed) return false;

    const recCanon = canonFinalText(this.finalText());
    const fileCanon = canonFinalText(raw);
    const fileTok = ntok(fileCanon).length;
    const recTok = ntok(recCanon).length;
    if (fileTok > 0 && recTok < fileTok * 0.8) {
      this.edits = savedEdits;
      this.confirmed = savedConfirmed;
      this.pending = savedPending;
      return false;
    }
    return true;
  }

  async hydrateFromFinalNote(opts) {
    opts = opts || {};
    if (!this.DATA) return;
    if (this._hydratingFinal) return;
    if (opts.fromWatch && (this.typingSaveTimer || this._pendingUiKey || this.finalSyncTimer || this._writingFinalMd)) return;
    const targetPath = this.getFinalNotePath();
    const existing = this.app.vault.getAbstractFileByPath(targetPath);
    if (!(existing instanceof TFile)) {
      if (this.plugin.settings.autoSyncFinalMd && !opts.fromWatch) this.scheduleFinalMdSync(150);
      return;
    }
    this._hydratingFinal = true;
    try {
      const cur = await this.app.vault.read(existing);
      const expected = this.finalText();
      if (canonFinalText(cur) === canonFinalText(expected)) {
        this.syncStatus = "idle";
        this.updateSyncPill();
        return;
      }
      const changed = this.importFinalDocument(cur);
      if (changed) {
        this.renderFinal();
        this.paintAll();
        if (this.curLoaded && this.U[this.curLoaded]) this.loadEditor(this.curLoaded);
        this.requestSave();
        this.toast(this.T("importedFinal"));
      }
      this.syncStatus = "idle";
      this.updateSyncPill();
    } catch (err) {
      console.warn("Comparative Editor final MD hydrate skipped:", err);
    } finally {
      this._hydratingFinal = false;
    }
  }

  /* ───────── Live Final Document Pane ───────── */
  renderFinal() {
    const frag = document.createDocumentFragment();
    if (this.DATA.docTitle) {
      const h = document.createElement("div");
      h.className = "ftitle"; h.dir = "auto";
      h.textContent = this.DATA.docTitle;
      frag.appendChild(h);
    }
    this.finalMap = {};
    this.unitWords = {};
    this._markedCur = null;
    let totalW = words(this.DATA.docTitle || "").length;
    this.DATA.paras.forEach(p => {
      const pe = document.createElement("p"); pe.className = "fp"; pe.dir = "auto";
      p.units.forEach((u, idx) => {
        const k = "p" + p.p + "-u" + u.i;
        if (idx) pe.appendChild(document.createTextNode(" "));
        const sp = document.createElement("span");
        sp.className = "lr-fu";
        sp.dataset.key = k;
        const txt = this.effText(k);
        sp.textContent = txt;
        if (this.docEdit) {
          sp.setAttribute("contenteditable", this._fuCe || (this._fuCe = fuEditableValue()));
          sp.spellcheck = false;
          sp.setAttribute("role", "textbox");
        }
        const wc = words(txt).length;
        this.unitWords[k] = wc;
        totalW += wc;
        this.finalMap[k] = sp;
        pe.appendChild(sp);
      });
      frag.appendChild(pe);
    });
    this.totalFinalWords = totalW;
    this.refs.finalBody.innerHTML = "";
    this.refs.finalBody.appendChild(frag);
    this.paintFinalMarks();
    this.updateFinalStat();
  }

  updateFinalUnit(k) {
    const sp = this.finalMap[k];
    if (!sp) return;
    const txt = this.effText(k);
    if (sp.textContent !== txt) {
      if (document.activeElement === sp) {
        const live = words(txt).length;
        this.totalFinalWords += live - (this.unitWords[k] || 0);
        this.unitWords[k] = live;
        return;
      }
      sp.textContent = txt;
      const nw = words(txt).length;
      this.totalFinalWords += nw - (this.unitWords[k] || 0);
      this.unitWords[k] = nw;
    }
  }
  paintFinalMarks(onlyKey) {
    if (onlyKey && this._markedCur && this.finalMap[this._markedCur] && this.finalMap[onlyKey]) {
      if (this._markedCur !== this.curLoaded && this.finalMap[this._markedCur]) {
        this.finalMap[this._markedCur].classList.remove("cur");
      }
      if (this.curLoaded && this.finalMap[this.curLoaded]) {
        this.finalMap[this.curLoaded].classList.add("cur");
      }
      this._markedCur = this.curLoaded;
      this.finalMap[onlyKey].classList.toggle("ed", this.edits[onlyKey] !== undefined);
      this.finalMap[onlyKey].classList.toggle("pend", this.isPending(onlyKey));
      this.finalMap[onlyKey].classList.toggle("conf", this.isConfirmed(onlyKey));
      return;
    }
    Object.keys(this.finalMap).forEach(k => {
      const sp = this.finalMap[k];
      sp.classList.toggle("cur", k === this.curLoaded);
      sp.classList.toggle("ed", this.edits[k] !== undefined);
      sp.classList.toggle("pend", this.isPending(k));
      sp.classList.toggle("conf", this.isConfirmed(k));
    });
    this._markedCur = this.curLoaded;
  }
  updateFinalStat() {
    if (!this.DATA || !this.ORDER.length) return;
    const { conf, pend, ed: edCount } = this.statusCounts();
    this.refs.finalStat.textContent = this.T("finalStat")(this.totalFinalWords, conf, this.ORDER.length, pend, edCount);
  }
  scrollFinalTo(k) {
    const sp = this.finalMap[k], fb = this.refs.finalBody;
    if (!sp || !fb) return;
    const r = sp.getBoundingClientRect(), rb = fb.getBoundingClientRect();
    const top = fb.scrollTop + (r.top - rb.top) - fb.clientHeight / 2 + r.height / 2;
    fb.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }

  finalText() {
    if (!this.DATA) return "";
    let out = this.DATA.docTitle ? (this.DATA.docTitle + "\n\n") : "";
    this.DATA.paras.forEach(p => {
      out += p.units.map(u => this.effText("p" + p.p + "-u" + u.i)).join(" ") + "\n\n";
    });
    return out.trim() + "\n";
  }

  logText() {
    const rows = [];
    this.DATA.paras.forEach(p => p.units.forEach(u => {
      const k = "p" + p.p + "-u" + u.i;
      if (!this.isReviewed(k)) return;
      const ed_ = this.edits[k] !== undefined;
      rows.push({
        p: p.p, n: u.i + 1,
        type: ed_ ? this.T("logManual") : (this.choice[k] === BASE ? this.T("logKeepBase") : this.T("logAdopt")(this.choice[k])),
        base: u.base, txt: this.effText(k)
      });
    }));
    if (!rows.length) return this.T("logEmpty");
    return rows.map(r => this.T("logRow")(r)).join("\n\n");
  }

  updateSyncPill() {
    const btn = this.refs.btnSyncPill, tx = this.refs.syncTxt;
    if (!btn || !tx) return;
    btn.classList.remove("synced", "saving", "err");
    const finalPath = this.getFinalNotePath();
    const shortName = finalPath.split("/").pop();
    const trunc = shortName.length > 26 ? shortName.slice(0, 22) + "….md" : shortName;
    if (!this.plugin.settings.autoSyncFinalMd) {
      btn.classList.add("synced");
      tx.textContent = this.T("syncManual");
      btn.title = finalPath;
    } else if (this.syncStatus === "err") {
      btn.classList.add("err");
      tx.textContent = this.T("syncErr");
      btn.title = finalPath;
    } else if (this.syncStatus === "saving") {
      btn.classList.add("saving");
      tx.textContent = this.T("syncSaving")(trunc);
      btn.title = this.T("syncTip")(finalPath);
    } else {
      btn.classList.add("synced");
      tx.textContent = this.T("syncIdle")(trunc);
      btn.title = this.T("syncTip")(finalPath);
    }
  }

  openModal(kind) {
    this.flushTypingUI();
    this.modalKind = kind;
    if (kind === "final") { this.refs.mT.textContent = this.T("finalDoc"); this.refs.out.value = this.finalText(); }
    else if (kind === "log") { this.refs.mT.textContent = this.T("changeLog"); this.refs.out.value = this.logText(); }
    else if (kind === "help") { this.refs.mT.textContent = this.T("helpTitle"); this.refs.out.value = this.T("helpBody"); }
    this.refs.ov.classList.add("on");
  }

  toast(msg, action, ms) {
    const t = this.refs.toast;
    if (!t) return;
    t.innerHTML = "";
    t.appendChild(document.createTextNode(msg));
    if (action) {
      const b = document.createElement("button");
      b.textContent = action.label;
      b.onclick = () => { action.fn(); t.classList.remove("on"); };
      t.appendChild(b);
    }
    t.classList.add("on");
    clearTimeout(t.__t);
    t.__t = setTimeout(() => t.classList.remove("on"), ms || (action ? 5500 : 1800));
  }

  applyUILang() {
    const lang = (this.plugin.settings.uiLang === "ar") ? "ar" : "en";
    this.rootEl.dataset.ui = lang;
    /* keep the real `dir` in sync too: the progress-bar click maps its x position
       from it, and native controls / scrollbars follow it */
    this.rootEl.setAttribute("dir", lang === "ar" ? "rtl" : "ltr");
    this.rootEl.querySelectorAll("[data-i18n]").forEach(el => {
      const k = el.dataset.i18n;
      if (I18N[lang][k] !== undefined) el.textContent = this.T(k);
    });
    this.refs.btnPrev.textContent = this.T("prevArrow");
    this.refs.btnPrev.title = this.T("prevUnit");
    this.refs.btnNext.textContent = this.T("nextArrow");
    this.refs.btnNext.title = this.T("nextUnit");
    this.refs.btnFinal.textContent = this.T("finalDoc");
    this.refs.btnResync.textContent = this.T("resyncSources");
    this.refs.btnLog.textContent = this.T("changeLog");
    this.refs.btnHelp.textContent = this.T("helpBtn");
    this.refs.btnReset.textContent = this.T("resetBtn");
    this.refs.btnLang.textContent = this.T("langToggle");
    this.applyTheme();
    this.applyAudioLang();
    this.renderDocMode();
    this.collectAudioMarks();
    if (this.refs.btnPrevU) { this.refs.btnPrevU.textContent = this.T("prevUBtn"); this.refs.btnPrevU.title = this.T("prevUTitle"); }
    if (this.refs.btnPendingNext) { this.refs.btnPendingNext.textContent = this.T("pendingNextBtn"); this.refs.btnPendingNext.title = this.T("pendingNextTitle"); }
    if (this.refs.btnConfirmNext) { this.refs.btnConfirmNext.textContent = this.T("confirmNextBtn"); this.refs.btnConfirmNext.title = this.T("confirmNextTitle"); }
    this.refs.ed.placeholder = this.T("edPlaceholder");
    this.refs.hsplit.title = this.T("resizeHeight");
    this.rootEl.querySelectorAll(".lr-varsResize").forEach(el => { el.title = this.T("resizeCardTip"); });
    this.refs.splitter.title = this.T("resizeWidth");
    this.refs.selDiffRep.textContent = this.T("selDiffRep");
    this.refs.selDiffRep.title = this.T("selDiffRepTip");
    this.refs.selCopy.textContent = this.T("copyBtn");
    this.refs.selSwap.textContent = this.T("selSwap");
    this.refs.selIns.textContent = this.T("selIns");
    this.syncEdPin();

    if (this.DATA && this.ORDER.length) {
      this.DATA.paras.forEach(p => {
        const sec = this.rootEl.querySelector('.lr-para[data-para="' + p.p + '"]');
        if (!sec) return;
        const t1 = sec.querySelector(".phTitle"); if (t1) t1.textContent = this.T("paraHead")(p.p);
        const t2 = sec.querySelector(".phUnits"); if (t2) t2.textContent = this.T("unitCount")(p.units.length);
        const t3 = sec.querySelector(".phAdopt"); if (t3) t3.textContent = this.T("adoptParaFrom");
      });
      this.rootEl.querySelectorAll(".lr-chip[data-m]").forEach(ch => ch.title = this.T("simTooltip")(ch.dataset.m));
      this.rootEl.querySelectorAll(".lr-chip.none").forEach(ch => ch.title = this.T("noMatchTip"));
      this.rootEl.querySelectorAll(".simPill").forEach(p => p.textContent = this.T("simPill")(p.dataset.pct));
      this.rootEl.querySelectorAll(".agreePill").forEach(p => p.textContent = this.T("agreePill")(p.dataset.pct));
      this.rootEl.querySelectorAll(".lr-var .lr-cpy").forEach(b => { b.textContent = this.T("copyBtn"); b.title = this.T("copyFullTitle"); });
      this.rootEl.querySelectorAll('.lr-zoomBtn[data-zoom="1"]').forEach(b => { b.title = this.T("cardZoomIn"); });
      this.rootEl.querySelectorAll('.lr-zoomBtn[data-zoom="-1"]').forEach(b => { b.title = this.T("cardZoomOut"); });
      this.rootEl.querySelectorAll(".absMsg").forEach(x => x.textContent = this.T("absentNote"));
      this.rootEl.querySelectorAll(".srcLab").forEach(x => x.textContent = this.T("sourceCardName"));
      this.rootEl.querySelectorAll(".srcPill").forEach(x => x.textContent = this.T("sourceCardPill"));
      this.rootEl.querySelectorAll(".srcLab").forEach(x => x.textContent = this.T("sourceCardName"));
      this.rootEl.querySelectorAll(".srcPill").forEach(x => x.textContent = this.T("sourceCardPill"));
      this.paintAll();
      if (this.curLoaded) {
        this.buildEdBar(this.curLoaded);
        this.updateEdHeader();
        this.updateStats();
        this.renderDiffPreview();
      }
      this.updateFinalStat();
      this.updateSyncPill();
      if (this.refs.ov.classList.contains("on") && this.modalKind) this.openModal(this.modalKind);
    }
  }

  applyTheme() {
    const dark = this.plugin.settings.theme === "dark";
    this.rootEl.dataset.theme = dark ? "dark" : "light";
    if (this.refs.btnTheme) {
      this.refs.btnTheme.textContent = dark ? this.T("themeToLight") : this.T("themeToDark");
      this.refs.btnTheme.title = this.T("themeTitle");
    }
  }

  /* ───────── Wire Interactions & Scoped Shortcuts ───────── */
  wireEvents() {
    const r = this.refs, ed = r.ed;

    // Editor input & scoped keyboard shortcuts (stopPropagation so Obsidian hotkeys don't hijack Ctrl+Z)
    ed.addEventListener("input", () => {
      const k = this.curLoaded; if (!k) return;
      const manual = !this.programmatic;
      this.histPush(k, ed.value, manual);
      this.applyEdit(k, ed.value, manual);
    });
    ed.addEventListener("keydown", e => {
      /* you started writing: the arrows belong to the text again, not the player */
      if (this.activePane === "audio" && !e.ctrlKey && !e.metaKey && !e.altKey &&
          (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter" || e.key === "Delete")) {
        this.setActivePane("editor", false);
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); e.stopPropagation(); if (e.shiftKey) this.pendingAndNext(); else this.confirmAndNext(); return;
      }
      const z = (e.key === "z" || e.key === "Z" || e.key === "я");
      if ((e.ctrlKey || e.metaKey) && z) {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) this.redoText(); else this.undoText();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "y" || e.key === "Y")) {
        e.preventDefault(); e.stopPropagation(); this.redoText(); return;
      }
      if (e.key === "Tab" && !e.shiftKey) {
        /* Tab leaves the text and hands the keys to the player (original plugin behaviour) */
        e.preventDefault(); e.stopPropagation();
        this.toggleActivePane();
        return;
      }
      if (e.key === "Escape") { e.stopPropagation(); ed.blur(); this.rootEl.focus(); this.setActivePane("editor", false); }
    });

    ed.addEventListener("pointerdown", () => {
      if (this.activePane !== "editor") this.setActivePane("editor", false);
    });
    const rememberSel = () => {
      try { this.edSel = { s: ed.selectionStart, e: ed.selectionEnd }; } catch (e) {}
      this.syncEdPin();
    };
    ["select", "keyup", "mouseup", "blur", "focus"].forEach(ev => ed.addEventListener(ev, rememberSel));
    this._docSelChange = () => { if (document.activeElement === ed) rememberSel(); };
    document.addEventListener("selectionchange", this._docSelChange);
    ed.addEventListener("scroll", () => {
      if (r.edBackdrop && r.edBackdrop.style.display === "block") r.edBackdrop.scrollTop = ed.scrollTop;
    });
    if (typeof ResizeObserver !== "undefined") {
      this._edResizeObs = new ResizeObserver(() => {
        if (r.edBackdrop && r.edBackdrop.style.display === "block") {
          r.edBackdrop.style.width = ed.clientWidth + "px";
          r.edBackdrop.style.height = ed.clientHeight + "px";
          r.edBackdrop.scrollTop = ed.scrollTop;
        }
      });
      this._edResizeObs.observe(ed);
    }
    // Scoped root shortcuts (only when focus is inside this Comparative Editor tab, outside textarea/input)
    this.rootEl.addEventListener("keydown", e => {
      const tag = (e.target.tagName || "").toUpperCase();
      const inField = isTypingTarget(e.target);
      /* the audio pane owns Space / arrows even while the caret sits in the text
         box; letters (l, -, =) stay typable there, so they need !inField */
      if (this.activePane === "audio" && this.handlePlayerKey(e, inField)) return;
      if (inField) return;
      /* a focused button keeps its own Space / Enter activation */
      if (tag === "BUTTON" && (e.key === " " || e.code === "Space" || e.key === "Enter")) return;

      /* Tab / ` switch between the audio pane and the editor (with play/pause on switch) */
      if ((e.key === "Tab" || e.key === "`") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation(); this.toggleActivePane(); return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "j" || e.key === "J") { e.preventDefault(); this.goNext(); }
      else if (e.key === "k" || e.key === "K") { e.preventDefault(); this.goPrev(); }
      else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        if (this.docEdit) this.focusFinalUnit(this.curLoaded || this.curKey);
        else ed.focus();
      }
      else if (e.key === "a" || e.key === "A") { e.preventDefault(); this.toggleAudioMode(); }
      else if (e.key === "d" || e.key === "D") { e.preventDefault(); this.toggleDocEdit(); }
      else if (e.key === "m" || e.key === "M") { e.preventDefault(); this.markCurrentUnit(); }
      else if (/^[1-9]$/.test(e.key)) {
        const m = this.activeModels()[+e.key - 1], u = this.U[this.curLoaded];
        if (u && u.v[m]) {
          this.choice[this.curLoaded] = m;
          delete this.edits[this.curLoaded];
          this.triggerSave();
          this.loadEditor(this.curLoaded, u.v[m]);
          this.paintAll();
        }
      } else if (e.key === "0") {
        const k = this.curLoaded;
        if (k) { delete this.choice[k]; delete this.edits[k]; this.triggerSave(); this.loadEditor(k); this.paintAll(); }
      }
    });

    // Floating selection bar over inert variant cards (strips red <del> text when word/char diffs are active)
    const hideSelbar = () => { this.pendingDiffRep = null; if (this.selbarEl) this.selbarEl.style.display = "none"; };
    const showSelbar = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return hideSelbar();
      const node = sel.anchorNode;
      if (!node || !r.review.contains(node.nodeType === 3 ? node.parentNode : node)) return hideSelbar();
      const t = cleanSelectionText(sel, this.charMode);
      if (!t) return hideSelbar();
      this.selText = t;
      this.pendingDiffRep = this.diffOn
        ? resolveDiffReplace(sel, this.charMode, ".lr-var[data-m] .lr-vt", ".lr-unit")
        : null;
      r.selDiffRep.style.display = this.pendingDiffRep ? "" : "none";
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return hideSelbar();
      const sb = this.selbarEl;
      sb.style.display = "flex"; sb.style.left = "0px"; sb.style.top = "0px";
      const bw = sb.offsetWidth || 210, bh = sb.offsetHeight || 34;
      let left = rect.left + rect.width / 2 - bw / 2;
      left = Math.max(8, Math.min(window.innerWidth - bw - 8, left));
      let top = rect.top - bh - 8;
      if (top < 54) top = rect.bottom + 8;
      sb.style.left = left + "px"; sb.style.top = top + "px";
    };

    this.rootEl.addEventListener("copy", e => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      const node = sel.anchorNode;
      const el = node && (node.nodeType === 3 ? node.parentElement : node);
      if (!el || (!r.review.contains(el) && !r.diffPrev.contains(el))) return;
      const frag = sel.getRangeAt(0).cloneContents();
      if (!frag.querySelector("del") && !(el.closest && el.closest("del"))) return;
      const cleaned = cleanSelectionText(sel, this.charMode);
      if (e.clipboardData) { e.clipboardData.setData("text/plain", cleaned); e.preventDefault(); }
    });
    r.review.addEventListener("pointerdown", e => {
      this.flushTypingUI();
      const handle = e.target.closest(".lr-varsResize");
      if (!handle) return;
      e.preventDefault();
      e.stopPropagation();
      const vs = handle.previousElementSibling;
      if (!vs) return;
      const startY = e.clientY;
      const startH = vs.getBoundingClientRect().height;
      const maxLim = Math.max(vs.scrollHeight + 12, Math.round(window.innerHeight * 0.85), 600);
      handle.classList.add("on");
      try { handle.setPointerCapture(e.pointerId); } catch (_) {}
      const onMove = ev => {
        const h = Math.round(Math.max(95, Math.min(maxLim, startH + (ev.clientY - startY))));
        if (this.showAll || this.peekKeys.size > 0) {
          vs.style.maxHeight = h + "px";
        } else {
          this.rootEl.querySelectorAll(".lr-varsScroll").forEach(x => { if (x.style.maxHeight) x.style.maxHeight = ""; });
        }
        this.rootEl.style.setProperty("--lr-vars-maxh", h + "px");
      };
      const onUp = () => {
        handle.classList.remove("on");
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        this.triggerSave();
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });
    r.review.addEventListener("dblclick", e => {
      const handle = e.target.closest(".lr-varsResize");
      if (!handle) return;
      e.preventDefault();
      e.stopPropagation();
      this.rootEl.style.removeProperty("--lr-vars-maxh");
      if (this.project) delete this.project.varsH;
      this.rootEl.querySelectorAll(".lr-varsScroll").forEach(x => { x.style.maxHeight = ""; });
      this.triggerSave();
      this.toast(this.T("cardHeightReset"));
    });
    r.review.addEventListener("mousedown", () => { this.flushTypingUI(); if (this.activePane !== "editor") this.setActivePane("editor", false); });
    r.review.addEventListener("mouseup", () => setTimeout(showSelbar, 10));
    r.review.addEventListener("keyup", () => setTimeout(showSelbar, 10));
    r.review.addEventListener("scroll", hideSelbar, true);
    this._docMouseDown = e => { if (this.selbarEl && !this.selbarEl.contains(e.target)) hideSelbar(); };
    document.addEventListener("mousedown", this._docMouseDown);

    [r.selDiffRep, r.selCopy, r.selSwap, r.selIns].forEach(b => b.addEventListener("mousedown", e => e.preventDefault()));
    r.selDiffRep.addEventListener("click", () => {
      if (this.pendingDiffRep) this.applyDiffReplace(this.pendingDiffRep);
      hideSelbar();
    });
    r.selCopy.addEventListener("click", () => { navigator.clipboard.writeText(this.selText); this.toast(this.T("copiedSel")); hideSelbar(); });
    r.selSwap.addEventListener("click", () => { this.swapIntoEditor(this.selText); hideSelbar(); });
    r.selIns.addEventListener("click", () => { this.insertIntoEditor(this.selText); hideSelbar(); });

    // Review pane click (cards stay completely inert!)
    r.doc.addEventListener("click", e => {
      this.rootEl.focus({ preventScroll: true });
      if (this.handleAudioMarkClick(e)) return;
      const bulk = e.target.closest(".bulk");
      if (bulk) {
        const m = bulk.dataset.m, p = bulk.closest(".lr-para");
        p.querySelectorAll(".lr-unit").forEach(el => {
          const k = el.dataset.key, u = this.U[k];
          if (u.v[m] && this.edits[k] === undefined) this.choice[k] = m;
        });
        this.triggerSave(); this.paintAll(); this.loadEditor(this.curLoaded || this.ORDER[0]);
        this.toast(this.T("adoptedPara")(m));
        return;
      }
      const zb = e.target.closest(".lr-zoomBtn");
      if (zb) {
        e.preventDefault();
        e.stopPropagation();
        const card = zb.closest(".lr-var");
        const dir = Number(zb.dataset.zoom) || 0;
        this.nudgeCardZoom(this.cardZoomKey(card), dir);
        return;
      }
      const cp = e.target.closest(".lr-cpy");
      if (cp) {
        const card = cp.closest(".lr-var");
        navigator.clipboard.writeText(card.__text || "");
        this.toast(card.dataset.src ? this.T("copiedSource") : this.T("copiedModel")(card.dataset.m || ""));
        return;
      }
      const peekBtn = e.target.closest(".lr-peekBtn");
      if (peekBtn) {
        e.preventDefault();
        e.stopPropagation();
        const uEl = peekBtn.closest(".lr-unit");
        if (uEl) this.toggleUnitPeek(uEl.dataset.key);
        return;
      }
      if (e.target.closest(".lr-varsResize")) return;
      if (e.target.closest(".lr-var")) return; // INERT: never modifies editor
      const unitEl = e.target.closest(".lr-unit");
      if (unitEl) {
        if ((window.getSelection() || "").toString().length) return;
        const k = unitEl.dataset.key;
        if (!this.confirmed[k] && !this.choice[k] && this.edits[k] === undefined) {
          this.choice[k] = BASE;
          this.requestSave();
        }
        this.setFocus(k, { noScroll: true, text: this.effText(k) });
      }
    });

    // Live Final Document: click-to-jump (and in-document editing when Document layout is on)
    r.finalBody.addEventListener("click", e => {
      const sp = e.target.closest(".lr-fu"); if (!sp) return;
      if ((window.getSelection() || "").toString().length) return;
      const k = sp.dataset.key;
      if (k !== this.curLoaded) this.setFocus(k, { force: true, keepCaret: !!this.docEdit });
    });
    r.finalBody.addEventListener("focusin", e => {
      const sp = e.target.closest && e.target.closest(".lr-fu");
      if (!sp || !this.docEdit) return;
      if (this.activePane !== "editor") this.setActivePane("editor", false);
      const k = sp.dataset.key;
      if (k && k !== this.curLoaded) this.setFocus(k, { force: true, noScroll: true, keepCaret: true });
    });
    r.finalBody.addEventListener("pointerdown", e => {
      if (this.docEdit && this.activePane !== "editor") this.setActivePane("editor", false);
      this.handleDocAdvancePointer(e);
    });

    r.finalBody.addEventListener("compositionstart", () => { this._fuComposing = true; });
    r.finalBody.addEventListener("compositionend", e => {
      this._fuComposing = false;
      this.onFinalUnitInput(e.target && e.target.closest && e.target.closest(".lr-fu"));
    });
    r.finalBody.addEventListener("input", e => {
      if (this._fuComposing) return;
      this.onFinalUnitInput(e.target && e.target.closest && e.target.closest(".lr-fu"));
    });
    r.finalBody.addEventListener("beforeinput", e => {
      if (!this.docEdit) return;
      if (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak") { e.preventDefault(); return; }
      const sp = e.target && e.target.closest && e.target.closest(".lr-fu");
      if (!sp) return;
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const r = sel.getRangeAt(0);
        const anc = r.commonAncestorContainer;
        if (!sp.contains(anc) && anc !== sp) e.preventDefault();
      }
    });
    r.finalBody.addEventListener("paste", e => {
      const sp = e.target && e.target.closest && e.target.closest(".lr-fu");
      if (!sp || !this.docEdit) return;
      e.preventDefault();
      const raw = ((e.clipboardData || window.clipboardData).getData("text/plain") || "").replace(/\r\n?/g, " ").replace(/\n/g, " ");
      try { document.execCommand("insertText", false, raw); } catch (err) {}
    });
    r.finalBody.addEventListener("keydown", e => {
      const sp = e.target && e.target.closest && e.target.closest(".lr-fu");
      if (!sp || !this.docEdit || !sp.isContentEditable) return;
      if (this.activePane === "audio" && !e.ctrlKey && !e.metaKey && !e.altKey &&
          (e.key.length === 1 || e.key === "Backspace" || e.key === "Enter" || e.key === "Delete")) {
        this.setActivePane("editor", false);
      }
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault(); e.stopPropagation(); if (e.shiftKey) this.pendingAndNext(); else this.confirmAndNext(); return;
      }
      const z = (e.key === "z" || e.key === "Z" || e.key === "я");
      if ((e.ctrlKey || e.metaKey) && z) {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) this.redoText(); else this.undoText();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "y" || e.key === "Y")) {
        e.preventDefault(); e.stopPropagation(); this.redoText(); return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[biuBIU]$/.test(e.key)) { e.preventDefault(); return; }
      if (e.key === "Tab" && !e.shiftKey) {
        e.preventDefault(); e.stopPropagation(); this.toggleActivePane(); return;
      }
      if (e.key === "Enter") { e.preventDefault(); return; }
      if (e.key === "Escape") { e.stopPropagation(); sp.blur(); this.rootEl.focus(); this.setActivePane("editor", false); return; }
      const edge = caretAtEdges(sp);
      if (e.key === "ArrowLeft" && !e.ctrlKey && !e.metaKey && !e.altKey && edge.start) {
        e.preventDefault(); this.goPrev(); return;
      }
      if (e.key === "ArrowRight" && !e.ctrlKey && !e.metaKey && !e.altKey && edge.end) {
        e.preventDefault(); this.goNext(); return;
      }
      if (e.key === "Backspace" && !e.ctrlKey && !e.metaKey && !e.altKey && edge.start) {
        e.preventDefault(); this.goPrev(); return;
      }
    });
    if (r.btnDocEdit) r.btnDocEdit.onclick = () => this.toggleDocEdit();

    // Checkboxes & toolbar buttons
    r.cbDiff.addEventListener("change", e => { this.diffOn = e.target.checked; this.paintAll(); this.renderDiffPreview(); });
    r.cbAll.addEventListener("change", e => {
      this.showAll = e.target.checked;
      this.peekKeys.clear();
      this.foldedKeys.clear();
      this.paintAll();
    });
    r.cbSource.addEventListener("change", e => {
      this.showSource = e.target.checked;
      this.rootEl.querySelectorAll(".lr-var.lr-srcRef").forEach(el => { el.style.display = this.showSource ? "" : "none"; });
    });
    r.cbChar.addEventListener("change", e => { this.charMode = e.target.checked; this.paintAll(); this.renderDiffPreview(); });
    r.btnDiff.onclick = () => { this.diffPrevOn = !this.diffPrevOn; this.renderDiffPreview(); };

    r.btnClear.onclick = () => {
      const k = this.curLoaded; if (!k) return;
      delete this.edits[k]; delete this.choice[k];
      this.triggerSave(); this.loadEditor(k); this.paintUnit(k); this.paintAll();
      this.toast(this.T("restoredBase"));
    };
    if (r.btnPrevU) r.btnPrevU.onclick = () => this.goPrev();
    if (r.btnPendingNext) r.btnPendingNext.onclick = () => this.pendingAndNext();
    if (r.btnConfirmNext) r.btnConfirmNext.onclick = () => this.confirmAndNext();
    if (r.btnPendingJump) r.btnPendingJump.onclick = () => this.jumpToPending();
    r.btnPrev.onclick = () => this.goPrev();
    r.btnNext.onclick = () => this.goNext();
    if (r.progWrap) {
      r.progWrap.addEventListener("click", e => {
        if (!this.ORDER.length) return;
        const rect = r.progWrap.getBoundingClientRect();
        if (!rect.width) return;
        const isRtl = this.rootEl.getAttribute("dir") === "rtl";
        const frac = Math.max(0, Math.min(0.999999, (isRtl ? (rect.right - e.clientX) : (e.clientX - rect.left)) / rect.width));
        const targetIdx = Math.floor(frac * this.ORDER.length);
        this.setFocus(this.ORDER[targetIdx], { force: true });
      });
    }
    r.btnSyncPill.onclick = () => this.openFinalNoteInSplit();
    r.btnOpenMd.onclick = () => this.openFinalNoteInSplit();
    r.btnModalOpenMd.onclick = () => { r.ov.classList.remove("on"); this.openFinalNoteInSplit(); };
    r.btnFinalCopy.onclick = () => { navigator.clipboard.writeText(this.finalText()); this.toast(this.T("copiedFinal")); };
    r.btnFinalFull.onclick = () => this.openModal("final");
    r.btnFinal.onclick = () => this.openModal("final");
    r.btnLog.onclick = () => this.openModal("log");
    r.btnHelp.onclick = () => this.openModal("help");
    r.btnResync.onclick = () => this.resyncFromFolderSources();
    r.btnClose.onclick = () => { this.modalKind = null; r.ov.classList.remove("on"); };
    r.ov.addEventListener("click", e => { if (e.target === r.ov) { this.modalKind = null; r.ov.classList.remove("on"); } });
    r.btnCopy.onclick = () => { navigator.clipboard.writeText(r.out.value); this.toast(this.T("copiedGeneric")); };
    r.btnReset.onclick = () => {
      if (!confirm(this.T("resetConfirm"))) return;
      this.choice = {}; this.edits = {}; this.confirmed = {}; this.pending = {}; this.hist = {};
      this.triggerSave(); this.renderFinal(); this.loadEditor(this.curLoaded || this.ORDER[0]); this.paintAll();
      this.toast(this.T("resetDone"));
    };
    r.btnTheme.onclick = async () => {
      this.plugin.settings.theme = (this.plugin.settings.theme === "dark") ? "light" : "dark";
      await this.plugin.saveSettings();
      this.plugin.refreshAllViewsLang();
    };
    r.btnLang.onclick = async () => {
      this.plugin.settings.uiLang = (this.plugin.settings.uiLang === "ar") ? "en" : "ar";
      await this.plugin.saveSettings();
      this.plugin.refreshAllViewsLang();
    };

    // Splitters (width & height — scoped to root container rect, not window, so Obsidian sidebars don't skew math!)
    let dragging = false;
    r.splitter.addEventListener("pointerdown", e => {
      dragging = true; r.splitter.classList.add("on"); r.splitter.setPointerCapture(e.pointerId);
    });
    r.splitter.addEventListener("pointermove", e => {
      if (!dragging) return;
      const box = r.split.getBoundingClientRect();
      const isEn = this.plugin.settings.uiLang !== "ar";
      const raw = isEn ? (e.clientX - box.left) / box.width * 100 : (box.right - e.clientX) / box.width * 100;
      const w = Math.max(22, Math.min(68, raw));
      this.rootEl.style.setProperty("--lr-edw", w.toFixed(1) + "%");
    });
    r.splitter.addEventListener("pointerup", () => { dragging = false; r.splitter.classList.remove("on"); this.triggerSave(); });

    let hdrag = false;
    r.hsplit.addEventListener("pointerdown", e => {
      hdrag = true; r.hsplit.classList.add("on"); r.hsplit.setPointerCapture(e.pointerId);
    });
    r.hsplit.addEventListener("pointermove", e => {
      if (!hdrag) return;
      const box = r.estack.getBoundingClientRect();
      const pct = Math.max(25, Math.min(80, (e.clientY - box.top) / box.height * 100));
      this.rootEl.style.setProperty("--lr-edh", pct.toFixed(1) + "%");
    });
    r.hsplit.addEventListener("pointerup", () => { hdrag = false; r.hsplit.classList.remove("on"); this.triggerSave(); });

    // Narrow-pane tabs
    r.mtabs.querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
      r.mtabs.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
      const p = b.dataset.p;
      r.review.classList.toggle("lr-hideM", p !== "review");
      r.editorPane.classList.toggle("lr-hideM", p !== "editor");
    }));
  }

  /* ═══════════════════════════════════════════════════════════════════════════
     AUDIO DOCK — waveform · transport · per-unit timestamps
     (ported from “Audio Transcript Review”, wired into the Comparative Editor shell)
     ═══════════════════════════════════════════════════════════════════════════ */

  wireAudio() {
    const r = this.refs;
    if (!r.auPlay) return;

    /* ── step selector (1/2/3/5/10/15/30 s or a custom value in ms) ── */
    [1, 2, 3, 5, 10, 15, 30].forEach(v => {
      const o = document.createElement("option");
      o.value = String(v); o.textContent = v + "s";
      r.auStep.appendChild(o);
    });
    const oc = document.createElement("option");
    oc.value = "custom"; oc.textContent = this.T("auCustom");
    r.auStep.appendChild(oc);
    r.auStep.value = String(this.auStep);
    if (!r.auStep.value) r.auStep.value = "custom";

    const applyStep = (persist) => {
      if (r.auStep.value === "custom") {
        r.auStepMs.style.display = ""; r.auMsUnit.style.display = "";
        if (!r.auStepMs.value) r.auStepMs.value = String(Math.round(this.auStep * 1000));
        const ms = parseFloat(r.auStepMs.value);
        if (isFinite(ms) && ms > 0) this.auStep = lrClamp(ms / 1000, 0.05, 3600);
      } else {
        r.auStepMs.style.display = "none"; r.auMsUnit.style.display = "none";
        this.auStep = parseFloat(r.auStep.value) || 5;
        r.auStepMs.value = String(Math.round(this.auStep * 1000));
      }
      r.auStep.title = this.T("auStepTip");
      r.auBack.title = this.T("auBack") + " · " + this.stepLabel();
      r.auFwd.title = this.T("auFwd") + " · " + this.stepLabel();
      if (persist !== false) {
        this.plugin.settings.audioSkipSeconds = this.auStep;
        this.plugin.saveSettings();
      }
    };
    r.auStep.onchange = () => applyStep(true);
    r.auStepMs.oninput = () => applyStep(true);
    applyStep(false);

    /* ── transport ── */
    r.auPlay.onclick = () => this.togglePlay();
    r.auBack.onclick = () => this.seekStep(-1);
    r.auFwd.onclick = () => this.seekStep(1);

    r.auSyncCb.checked = this.auPaneSync;
    r.auSyncCb.onchange = () => {
      this.auPaneSync = r.auSyncCb.checked;
      this.plugin.settings.audioPaneSync = this.auPaneSync;
      this.plugin.saveSettings();
    };
    r.auPaneBtn.onclick = () => this.toggleActivePane();

    r.auLoopCb.checked = !!this.auLoop;
    r.auLoopCb.onchange = () => {
      this.auLoop = r.auLoopCb.checked;
      this.plugin.settings.audioLoop = this.auLoop;
      this.plugin.saveSettings();
      if (this.audio) this.audio.el.loop = this.auLoop;
    };

    [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].forEach(v => {
      const o = document.createElement("option");
      o.value = String(v); o.textContent = v + "×";
      r.auSpeedSel.appendChild(o);
    });
    if (!r.auSpeedSel.querySelector('option[value="' + this.auSpeed + '"]')) this.auSpeed = 1;
    r.auSpeedSel.value = String(this.auSpeed);
    r.auSpeedSel.onchange = () => this.setAudioRate(parseFloat(r.auSpeedSel.value) || 1);

    r.auZIn.onclick = () => this.zoomWave(0.8);
    r.auZOut.onclick = () => this.zoomWave(1.25);
    r.auZFit.onclick = () => { this.zoom = { start: 0, end: (this.audio && this.audio.dur) || 1 }; this.drawWave(); };

    r.auBig.onclick = () => this.setAudioBig(!this.audioBig);
    r.auFold.onclick = () => this.setAudioOpen(!this.audioOpen, true);
    r.auPick.onclick = () => this.pickAudioFile();
    if (r.auImport) r.auImport.onclick = () => this.pickAudioToImport();
    if (r.btnAudio) r.btnAudio.onclick = () => this.toggleAudioMode();
    if (r.btnEdPlay) r.btnEdPlay.onclick = () => this.togglePlay();

    /* ── waveform interaction: scrub, hover, wheel zoom ── */
    const wrap = r.auWave;
    const tAt = ev => {
      const b = wrap.getBoundingClientRect();
      return this.xToT(lrClamp(ev.clientX - b.left, 0, b.width), b.width);
    };
    wrap.addEventListener("pointerdown", ev => {
      this.setActivePane("audio", true);   /* clicking the waveform plays it, like the original plugin */
      if (!this.audio || !this.audio.dur) return;
      this.auSeeking = true;
      try { wrap.setPointerCapture(ev.pointerId); } catch (e) {}
      this.seekTo(tAt(ev));
      ev.preventDefault();
    });
    wrap.addEventListener("pointermove", ev => {
      const t = tAt(ev);
      this.auHover = t;
      if (this.auSeeking) this.seekTo(t);
      else this.drawWave();
    });
    wrap.addEventListener("pointerup", ev => {
      if (!this.auSeeking) return;
      this.auSeeking = false;
      this.seekTo(tAt(ev));
    });
    wrap.addEventListener("pointerleave", () => { this.auHover = null; this.auSeeking = false; this.drawWave(); });

    /* drop an audio file straight onto the wave → copied into the chapter folder */
    const dragOn = (ev) => { ev.preventDefault(); wrap.classList.add("drop"); };
    wrap.addEventListener("dragenter", dragOn);
    wrap.addEventListener("dragover", dragOn);
    wrap.addEventListener("dragleave", () => wrap.classList.remove("drop"));
    wrap.addEventListener("drop", async (ev) => {
      ev.preventDefault();
      wrap.classList.remove("drop");
      const fl = ev.dataTransfer && ev.dataTransfer.files;
      if (!fl || !fl.length) return;
      const f = Array.from(fl).find(x => AUDIO_EXT.indexOf((String(x.name).split(".").pop() || "").toLowerCase()) >= 0) || fl[0];
      await this.importAudioBlob(f, f.name);
    });
    wrap.addEventListener("wheel", ev => {
      if (!this.audio || !this.audio.dur) return;
      ev.preventDefault();
      const { s, e, D } = this.viewWindow(), span = e - s;
      const nSpan = lrClamp(span * (ev.deltaY > 0 ? 1.25 : 0.8), 0.25, D);
      const b = wrap.getBoundingClientRect();
      const anchor = this.xToT(lrClamp(ev.clientX - b.left, 0, b.width), b.width);
      const frac = span ? (anchor - s) / span : 0;
      const ns = lrClamp(anchor - frac * nSpan, 0, Math.max(0, D - nSpan));
      this.zoom = { start: ns, end: ns + nSpan };
      this.drawWave();
    }, { passive: false });

    /* ── with the AUDIO pane active, Space / arrows must reach the player even when
          focus is parked in the text box or in Obsidian's own editor — catch them on
          the way down, before CodeMirror / the textarea act on the caret. ── */
    if (!this._docPaneKey) {
      this._docPaneKey = (e) => {
        if (this.activePane !== "audio" || !this.audio) return;
        const t = e.target;
        if (t && t.closest && t.closest("input, select, .modal, .modal-container, .prompt, .lr-modal")) return;
        const inText = isTypingTarget(t);
        if (this.handlePlayerKey(e, inText)) e.stopPropagation();
      };
      document.addEventListener("keydown", this._docPaneKey, true);
    }

    /* ── typing in the editor makes it the active pane (without stopping playback) ── */
    this.refs.ed.addEventListener("focus", () => {
      if (this.activePane !== "editor") this.setActivePane("editor", false);
    });
    /* touching anything in the dock makes the audio the active pane (no forced play) */
    r.audioDock.addEventListener("pointerdown", () => {
      if (this.activePane !== "audio") this.setActivePane("audio", false);
    }, true);

    if (typeof ResizeObserver !== "undefined") {
      this._auRO = new ResizeObserver(() => this.drawWave());
      this._auRO.observe(wrap);
    }

    this.setAudioOpen(this.audioOpen, false);
    this.setAudioBig(this.audioBig, false);
    this.startAudioRaf();
    this.applyAudioLang();
    this.drawWave();
    this.renderTransport();
  }

  applyAudioLang() {
    const r = this.refs;
    if (!r || !r.auPlay) return;
    this.renderAudioMode();
    if (r.btnEdPlay) r.btnEdPlay.title = this.T("auPlayTip");
    r.auPlay.title = this.T("auPlayTip");
    r.auBig.title = this.T("auBigTip");
    if (r.auImport) r.auImport.title = this.T("auImportTip");
    r.auPick.title = this.T("auPickTip");
    r.auFold.title = this.T("auCollapseTip");
    r.auZIn.title = this.T("auZoomInTip");
    r.auZOut.title = this.T("auZoomOutTip");
    r.auZFit.title = this.T("auFitTip");
    r.auSpeedSel.title = this.T("auSpeedTip");
    if (r.auSyncLbl) r.auSyncLbl.title = this.T("auPaneSyncTip");
    this.updatePaneUI();
    r.auLoopCb.parentElement.title = this.T("auLoopTip");
    r.auStep.title = this.T("auStepTip");
    this.refreshAudioMsg();
  }

  /* ── dock open / closed / tall ── */
  /* ── mode: EDITOR ONLY ⇄ EDITOR + AUDIO ────────────────────────────────
        Closing hides the whole dock (the space goes back to the transcript) and
        hands the keys to the editor. Playback is left alone — a hidden player
        keeps running, and the ▶ in the editor header still controls it. ── */
  setAudioOpen(open, persist) {
    this.audioOpen = !!open;
    if (this.rootEl) this.rootEl.classList.toggle("lr-audioClosed", !this.audioOpen);
    const r = this.refs;
    if (r && r.auFold) {
      r.auFold.textContent = this.audioOpen ? "▾" : "▸";
      r.auFold.title = this.T("auCollapseTip");
    }
    if (!this.audioOpen && this.activePane === "audio") this.setActivePane("editor", false);
    this.renderAudioMode();
    if (this.audioOpen) {
      this.drawWave();
      requestAnimationFrame(() => this.drawWave());
    }
    if (persist) { this.plugin.settings.audioDockOpen = this.audioOpen; this.plugin.saveSettings(); this.triggerSave(); }
  }

  /* keep the header pill in sync with the mode (icon, label, tooltip, state) */
  renderAudioMode() {
    const r = this.refs;
    if (!r || !r.btnAudio) return;
    const open = !!this.audioOpen;
    r.btnAudio.classList.toggle("on", open);
    r.btnAudio.classList.toggle("has", !!this.audio);
    r.btnAudio.setAttribute("aria-pressed", open ? "true" : "false");
    if (r.modeIc) r.modeIc.textContent = open ? "🎧" : "📄";
    if (r.modeLbl) r.modeLbl.textContent = this.T(open ? "auModeLblOn" : "auModeLblOff");
    r.btnAudio.title = this.T(open ? "auModeHide" : "auModeShow");
  }


  /* the one switch: editor only ⇄ editor + audio */
  toggleAudioMode(withToast) {
    this.setAudioOpen(!this.audioOpen, true);
    if (withToast !== false) this.toast(this.T(this.audioOpen ? "auModeToastOn" : "auModeToastOff"));
  }

  /* ── Document layout: edit in the Final pane, cards stay interactive ── */
  setDocEdit(on, persist) {
    this.docEdit = !!on;
    if (this.rootEl) this.rootEl.classList.toggle("lr-docEdit", this.docEdit);
    this.applyDocEditSpans();
    this.renderDocMode();
    if (this.docEdit && this.curLoaded) this.scrollFinalTo(this.curLoaded);
    if (persist) {
      this.plugin.settings.docEditLayout = this.docEdit;
      this.plugin.saveSettings();
    }
  }
  toggleDocEdit(withToast) {
    this.setDocEdit(!this.docEdit, true);
    if (withToast !== false) this.toast(this.T(this.docEdit ? "docModeToastOn" : "docModeToastOff"));
    if (this.docEdit) this.focusFinalUnit(this.curLoaded || this.curKey);
  }
  renderDocMode() {
    const r = this.refs;
    if (!r || !r.btnDocEdit) return;
    const on = !!this.docEdit;
    r.btnDocEdit.classList.toggle("on", on);
    r.btnDocEdit.setAttribute("aria-pressed", on ? "true" : "false");
    if (r.docModeIc) r.docModeIc.textContent = on ? "📝" : "✎";
    if (r.docModeLbl) r.docModeLbl.textContent = this.T(on ? "docModeLblOn" : "docModeLblOff");
    r.btnDocEdit.title = this.T(on ? "docModeHide" : "docModeShow");
    if (r.finalBody) r.finalBody.title = on ? this.T("docClickAdvanceTip") : "";
  }
  applyDocEditSpans() {
    const mode = this.docEdit ? (this._fuCe || (this._fuCe = fuEditableValue())) : "false";
    Object.keys(this.finalMap || {}).forEach(k => {
      const sp = this.finalMap[k];
      if (!sp) return;
      sp.setAttribute("contenteditable", mode);
      sp.spellcheck = false;
      if (this.docEdit) sp.setAttribute("role", "textbox");
      else sp.removeAttribute("role");
    });
  }
  focusFinalUnit(k) {
    if (!this.docEdit || !k) return;
    const sp = this.finalMap && this.finalMap[k];
    if (!sp || !sp.isContentEditable) return;
    try { sp.focus({ preventScroll: true }); } catch (e) { try { sp.focus(); } catch (e2) {} }
    const sel = window.getSelection();
    if (!sel) return;
    try {
      const range = document.createRange();
      range.selectNodeContents(sp);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) {}
  }
  onFinalUnitInput(sp) {
    if (!sp || !this.docEdit) return;
    const k = sp.dataset.key;
    if (!k || !this.U[k]) return;
    let val = (sp.textContent || "").replace(/\u00a0/g, " ");
    if (sp.childElementCount) {
      sp.textContent = val;
      try {
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(sp);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      } catch (e) {}
    }
    this.programmatic = true;
    if (this.refs.ed && k === this.curLoaded) this.refs.ed.value = val;
    this.programmatic = false;
    this.histPush(k, val, true);
    this.applyEdit(k, val, true);
  }

  setAudioBig(big, persist) {
    this.audioBig = !!big;
    if (this.rootEl) this.rootEl.classList.toggle("lr-audioBig", this.audioBig);
    if (this.refs && this.refs.auBig) this.refs.auBig.classList.toggle("on", this.audioBig);
    requestAnimationFrame(() => this.drawWave());
    if (persist) { this.plugin.settings.audioBigWave = this.audioBig; this.plugin.saveSettings(); this.triggerSave(); }
  }

  /* ── audio file discovery in the chapter folder ── */
  folderAudioFiles() {
    if (!this.file || !this.file.parent) return [];
    return (this.file.parent.children || [])
      .filter(f => f instanceof TFile && AUDIO_EXT.indexOf(String(f.extension || "").toLowerCase()) >= 0)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }

  async syncAudioForFolder() {
    const list = this.folderAudioFiles();
    this.audioList = list;
    if (this.refs && this.refs.auPick) this.refs.auPick.style.display = list.length > 1 ? "" : "none";
    if (!list.length) { await this.setupAudio(null); return; }

    const wantPath = (this.project && this.project.audioPath) || "";
    const pref = String(this.plugin.settings.audioFileName || "").toLowerCase();
    const stem = String((this.project && this.project.chapterStem) || (this.file ? this.file.basename : "")).toLowerCase();

    let pick = null;
    if (wantPath) pick = list.find(f => f.path === wantPath) || null;
    if (!pick && pref) pick = list.find(f => f.name.toLowerCase() === pref) || null;
    if (!pick && stem) pick = list.find(f => f.basename.toLowerCase() === stem) || null;
    if (!pick) pick = list.find(f => f.basename.toLowerCase() === "base") || null;
    if (!pick) pick = list[0];

    await this.setupAudio(pick);
  }

  /* ── import an audio file into the chapter folder ────────────────────────── */
  chapterFolderPath() {
    if (!this.file || !this.file.parent) return null;
    const p = this.file.parent.path;
    return (p && p !== "/") ? p : "";
  }

  async pickAudioToImport() {
    const folder = this.chapterFolderPath();
    if (folder === null) { new Notice(this.T("auImportNoFolder")); this.toast(this.T("auImportNoFolder")); return; }
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "audio/*,.mp3,.wav,.m4a,.m4b,.ogg,.oga,.flac,.aac,.opus,.webm,.mp4,.aiff,.aif,.wma";
    inp.style.display = "none";
    inp.addEventListener("change", async () => {
      const f = inp.files && inp.files[0];
      try { inp.remove(); } catch (e) {}
      if (f) await this.importAudioBlob(f, f.name);
    });
    document.body.appendChild(inp);
    inp.click();
  }

  /* Copy a File/Blob into the chapter folder and load it as the track.
     Never overwrites: “clip.mp3” → “clip (2).mp3”. */
  async importAudioBlob(blob, rawName) {
    const folder = this.chapterFolderPath();
    if (folder === null) { new Notice(this.T("auImportNoFolder")); return null; }

    const name = String(rawName || "audio.mp3").replace(/[\\/:*?"<>|]+/g, "-").trim() || "audio.mp3";
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (AUDIO_EXT.indexOf(ext) < 0) { new Notice(this.T("auImportBadType")); this.toast(this.T("auImportBadType"), null, 4000); return null; }

    const stem = name.slice(0, name.length - ext.length - 1);
    const dir = folder ? folder + "/" : "";
    let target = normalizePath(dir + name), i = 2;
    while (this.app.vault.getAbstractFileByPath(target)) {
      target = normalizePath(dir + stem + " (" + (i++) + ")." + ext);
    }

    this.toast(this.T("auImporting"), null, 4000);
    try {
      const buf = await blob.arrayBuffer();
      let created = null;
      if (typeof this.app.vault.createBinary === "function") {
        created = await this.app.vault.createBinary(target, buf);
      } else {
        created = await this.app.vault.create(target, buf);
      }
      const file = created || this.app.vault.getAbstractFileByPath(target);
      this.audioList = this.folderAudioFiles();
      if (this.refs && this.refs.auPick) this.refs.auPick.style.display = this.audioList.length > 1 ? "" : "none";
      await this.setupAudio(file);
      if (this.project) this.project.audioPath = file ? file.path : target;
      this.triggerSave();
      new Notice(this.T("auImportDone")(name));
      this.toast(this.T("auImportDone")(name), null, 3500);
      return file;
    } catch (e) {
      console.error("Comparative Editor audio import failed:", e);
      new Notice(this.T("auImportFail")(e && e.message ? e.message : e));
      this.toast(this.T("auImportFail")(e && e.message ? e.message : e), null, 4000);
      return null;
    }
  }

  async pickAudioFile() {
    const list = this.folderAudioFiles();
    if (!list.length) { this.toast(this.T("auNoAudio")); return; }
    if (list.length === 1) { await this.setupAudio(list[0]); return; }
    new AudioPickerModal(this.app, list, async f => { await this.setupAudio(f); });
  }

  async setupAudio(file) {
    if (this.audio && this.audio.el) { try { this.audio.el.pause(); } catch (e) {} }
    this.audio = null;
    this._auRestored = false;
    this.auHover = null;
    this.zoom = { start: 0, end: 1 };
    if (!file) { this.drawWave(); this.renderTransport(); this.refreshAudioMsg(); return; }

    const src = this.app.vault.getResourcePath(file);
    const a = new Audio();
    a.src = src;
    a.preload = "auto";
    a.loop = !!this.auLoop;
    a.playbackRate = this.auSpeed || 1;
    this.audio = { el: a, url: src, name: file.name, path: file.path, dur: 0, peaks: null, bucket: 0, sr: 0 };

    a.addEventListener("loadedmetadata", () => {
      if (!this.audio) return;
      if (isFinite(a.duration)) this.audio.dur = a.duration;
      this.zoom = { start: 0, end: this.audio.dur || 1 };
      this.restoreAudioPosition();
      this.drawWave(); this.renderTransport(); this.refreshAudioMsg();
    });
    a.addEventListener("play", () => { this.renderTransport(); this.setActivePane("audio", false); this.refreshAudioMsg(); });
    a.addEventListener("pause", () => { this.renderTransport(); this.refreshAudioMsg(); this.triggerSave(); });
    a.addEventListener("timeupdate", () => this.renderTransport());
    a.addEventListener("error", () => { this.refreshAudioMsg(); });

    /* decode the audio for the waveform (best effort, fully offline).
       Uncompressed formats (WAV/AIFF) can be enormous — decoding holds every sample
       in memory, so past a threshold we keep the player and skip the peaks. */
    const DECODE_LIMIT = 240 * 1024 * 1024;
    const fileSize = (file && file.stat && typeof file.stat.size === "number") ? file.stat.size : 0;
    if (fileSize > DECODE_LIMIT) {
      this.toast(this.T("auBigFile")(Math.round(fileSize / (1024 * 1024))), null, 5000);
      console.warn("Comparative Editor: skipping waveform decode for a " + Math.round(fileSize / 1048576) + " MB file");
      this.drawWave(); this.renderTransport(); this.refreshAudioMsg();
      if (this.refs && this.refs.btnAudio) this.refs.btnAudio.classList.add("on");
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        const ac = new AC();
        const res = await fetch(src);
        const ab = await res.arrayBuffer();
        const buf = await new Promise((ok, no) => ac.decodeAudioData(ab.slice(0), ok, no));
        const ch = buf.getChannelData(0);
        const ch2 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
        if (this.audio) {
          if (!this.audio.dur) this.audio.dur = buf.duration;
          const block = Math.max(1, Math.floor(buf.sampleRate / 400), Math.ceil(ch.length / 1500000));
          const nb = Math.ceil(ch.length / block);
          const peaks = new Float32Array(nb * 2);
          for (let b = 0; b < nb; b++) {
            let mn = 1, mx = -1;
            const s0 = b * block, s1 = Math.min(ch.length, s0 + block);
            for (let i = s0; i < s1; i++) {
              let v = ch[i];
              if (ch2) v = (v + ch2[i]) * 0.5;
              if (v < mn) mn = v;
              if (v > mx) mx = v;
            }
            peaks[b * 2] = mn; peaks[b * 2 + 1] = mx;
          }
          this.audio.peaks = peaks; this.audio.bucket = block; this.audio.sr = buf.sampleRate;
          this.zoom = { start: 0, end: this.audio.dur || 1 };
        }
        if (ac.close) ac.close();
      }
    } catch (e) {
      /* no peaks — the wave still works as a seek bar */
    }

    this.drawWave();
    this.renderTransport();
    this.refreshAudioMsg();
    if (this.refs && this.refs.btnAudio) this.refs.btnAudio.classList.add("on");
  }

  restoreAudioPosition() {
    if (this._auRestored || !this.audio) return;
    this._auRestored = true;
    const t = (this.project && this.project.audioTime) || 0;
    if (t > 0 && this.audio.dur && t < this.audio.dur - 0.15) {
      try { this.audio.el.currentTime = t; } catch (e) {}
    }
  }

  teardownAudio() {
    if (this._auRaf) { cancelAnimationFrame(this._auRaf); this._auRaf = null; }
    if (this._auRO) { try { this._auRO.disconnect(); } catch (e) {} this._auRO = null; }
    if (this.audio && this.audio.el) {
      const t = this.audio.el.currentTime || 0;
      if (this.project) this.project.audioTime = t;
      try { this.audio.el.pause(); } catch (e) {}
      this.audio = null;
    }
  }

  /* ── waveform geometry / drawing ── */
  viewWindow() {
    const D = (this.audio && this.audio.dur) || 1;
    const s = lrClamp(this.zoom.start, 0, D);
    const e = lrClamp(this.zoom.end, s + 0.05, D);
    return { s, e, D };
  }
  tToX(t, w) { const v = this.viewWindow(); return ((t - v.s) / (v.e - v.s)) * w; }
  xToT(x, w) { const v = this.viewWindow(); return lrClamp(v.s + (x / w) * (v.e - v.s), 0, (this.audio && this.audio.dur) || 0); }

  zoomWave(factor) {
    if (!this.audio || !this.audio.dur) return;
    const { s, e, D } = this.viewWindow();
    const mid = (s + e) / 2, half = lrClamp(((e - s) / 2) * factor, 0.125, D / 2);
    let ns = lrClamp(mid - half, 0, Math.max(0, D - half * 2));
    this.zoom = { start: ns, end: Math.min(D, ns + half * 2) };
    this.drawWave();
  }

  drawWave() {
    const r = this.refs;
    if (!r || !r.auCanvas || !r.auWave) return;
    const cv = r.auCanvas, wrap = r.auWave;
    const W = Math.max(60, wrap.clientWidth), H = Math.max(30, wrap.clientHeight);
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    cv.style.width = W + "px"; cv.style.height = H + "px";
    const g = cv.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    const css = getComputedStyle(this.rootEl || document.body);
    const col = (n, fb) => (css.getPropertyValue(n) || "").trim() || fb;
    const cWave = col("--lr-auWave", "#9aa1ad");
    const cLine = col("--lr-line", "#e8e3da");
    const cAcc = col("--lr-sol", "#0d9488");
    const cPlay = col("--lr-auPlay", "#dc2626");

    const mid = H / 2;
    if (!this.audio || !this.audio.dur) {
      g.strokeStyle = cLine; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(W, mid + 0.5); g.stroke();
      return;
    }
    const v = this.viewWindow();
    if (this.audio.peaks) {
      const bSec = this.audio.bucket / this.audio.sr;
      const total = this.audio.peaks.length / 2;
      const startB = Math.max(0, Math.floor(v.s / bSec));
      const endB = Math.min(total - 1, Math.ceil(v.e / bSec));
      g.fillStyle = cWave;
      if ((endB - startB) < W * 0.6) {
        for (let b = startB; b <= endB; b++) {
          const x0 = this.tToX(b * bSec, W), x1 = this.tToX((b + 1) * bSec, W);
          const y0 = mid - this.audio.peaks[b * 2 + 1] * (mid - 3);
          const y1 = mid - this.audio.peaks[b * 2] * (mid - 3);
          g.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
        }
      } else {
        const per = (endB - startB + 1) / W;
        for (let px = 0; px < W; px++) {
          const b0 = startB + Math.floor(px * per);
          const b1 = Math.min(endB, startB + Math.floor((px + 1) * per) - 1);
          let mn = 1, mx = -1;
          for (let b = b0; b <= b1; b++) {
            if (this.audio.peaks[b * 2] < mn) mn = this.audio.peaks[b * 2];
            if (this.audio.peaks[b * 2 + 1] > mx) mx = this.audio.peaks[b * 2 + 1];
          }
          if (mx < mn) continue;
          g.fillRect(px, mid - mx * (mid - 3), 1, Math.max(1, (mx - mn) * (mid - 3)));
        }
      }
    } else {
      g.strokeStyle = cLine;
      g.beginPath(); g.moveTo(0, mid + 0.5); g.lineTo(W, mid + 0.5); g.stroke();
    }

    /* played portion */
    const t = this.audio.el.currentTime || 0;
    const xp = this.tToX(t, W);
    if (xp > 0) { g.fillStyle = cAcc; g.globalAlpha = 0.13; g.fillRect(0, 0, Math.min(xp, W), H); g.globalAlpha = 1; }

    /* hover marker */
    if (this.auHover != null) {
      const xh = this.tToX(this.auHover, W);
      if (xh >= 0 && xh <= W) {
        g.strokeStyle = cAcc; g.globalAlpha = 0.5;
        g.beginPath(); g.moveTo(xh, 0); g.lineTo(xh, H); g.stroke(); g.globalAlpha = 1;
      }
    }

    /* unit timestamps */
    const marks = this.audioMarks || {};
    Object.keys(marks).forEach(k => {
      const mt = marks[k];
      if (!(mt >= v.s && mt <= v.e)) return;
      const xm = this.tToX(mt, W);
      g.strokeStyle = cAcc; g.globalAlpha = 0.75; g.lineWidth = 1;
      g.beginPath(); g.moveTo(xm, 0); g.lineTo(xm, 5); g.stroke();
      g.beginPath(); g.moveTo(xm, H - 5); g.lineTo(xm, H); g.stroke();
      g.globalAlpha = 1;
    });

    /* playhead */
    if (xp >= 0 && xp <= W) {
      g.strokeStyle = cPlay; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(xp, 0); g.lineTo(xp, H); g.stroke();
    }

    /* time ruler */
    g.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    g.fillStyle = cWave; g.globalAlpha = 0.75;
    const dur = v.e - v.s;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    let step = 3600;
    for (const st of steps) { if (st >= dur * (70 / Math.max(120, W))) { step = st; break; } }
    for (let tt = Math.ceil(v.s / step) * step; tt < v.e; tt += step) {
      const x = this.tToX(tt, W);
      g.fillRect(x, H - 4, 1, 4);
      g.fillText(lrFmtTimeFull(tt), x + 3, H - 6);
    }
    g.globalAlpha = 1;
  }

  /* ── transport actions ── */
  seekTo(t) {
    if (!this.audio || !this.audio.el) return;
    try { this.audio.el.currentTime = lrClamp(t, 0, this.audio.dur || 0); } catch (e) {}
    this.renderTransport();
    this.drawWave();
    if (this.project) this.project.audioTime = this.audio.el.currentTime || 0;
  }
  /* Seconds-based nudge (arrows ↑/↓) — independent of the ±step setting. */
  seekBy(sec) {
    if (!this.audio) { this.toast(this.T("auNoAudio")); return; }
    this.seekTo((this.audio.el.currentTime || 0) + sec);
  }

  /* ── player keys: owned by the AUDIO PANE, wherever the caret happens to be.
        The four arrows always belong to the player (that is the whole point: with
        the audio pane active they scrub, they never walk the caret). Space, Home /
        End, L and the zoom keys stay out of the text box, so writing keeps working.
        Returns true when the key was consumed (the caller then stops it). ── */
  handlePlayerKey(e, inField) {
    if (this.activePane !== "audio" || !this.audio) return false;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!plain) return false;
    const k = e.key;
    if (k === "ArrowRight") { this.seekStep(e.shiftKey ? 5 : 1); }
    else if (k === "ArrowLeft") { this.seekStep(e.shiftKey ? -5 : -1); }
    else if (k === "ArrowUp") { this.seekBy(e.shiftKey ? 30 : 10); }
    else if (k === "ArrowDown") { this.seekBy(e.shiftKey ? -30 : -10); }
    /* Space is the play key in the audio pane — it must never drop a stray space
       into the transcript. Home / End / L / zoom stay text keys inside the box. */
    else if (k === " " || k === "Spacebar" || e.code === "Space") { this.togglePlay(); }
    else if (inField) { return false; }
    else if (k === "Home") { this.seekTo(0); }
    else if (k === "End") { this.seekTo(this.audio.dur); }
    else if (k === "l" || k === "L") {
      this.auLoop = !this.auLoop;
      if (this.refs.auLoopCb) this.refs.auLoopCb.checked = this.auLoop;
      if (this.audio) this.audio.el.loop = this.auLoop;
      this.plugin.settings.audioLoop = this.auLoop; this.plugin.saveSettings();
      this.toast(this.T("auLoop") + (this.auLoop ? " ✓" : " ✕"));
    }
    else if (k === "-" || k === "_") { this.zoomWave(1.25); }
    else if (k === "=" || k === "+") { this.zoomWave(0.8); }
    else return false;
    e.preventDefault();
    return true;
  }

  seekStep(n) {
    if (!this.audio) { this.toast(this.T("auNoAudio")); return; }
    this.seekTo((this.audio.el.currentTime || 0) + n * this.auStep);
  }
  stepLabel() {
    return this.auStep >= 1 ? (Math.round(this.auStep * 10) / 10) + "s" : Math.round(this.auStep * 1000) + "ms";
  }
  setAudioRate(rate) {
    this.auSpeed = rate || 1;
    this.plugin.settings.audioSpeed = this.auSpeed;
    this.plugin.saveSettings();
    if (this.audio && this.audio.el) this.audio.el.playbackRate = this.auSpeed;
    if (this.refs && this.refs.auSpeedSel) this.refs.auSpeedSel.value = String(this.auSpeed);
    this.toast(this.T("auSpeedToast")(this.auSpeed));
  }
  async togglePlay() {
    if (!this.audio || !this.audio.el || !this.audio.dur) {
      this.toast(this.T("auNoAudio"));
      if (!this.audioOpen) this.setAudioOpen(true, true);
      return;
    }
    if (this.audio.el.paused) {
      if (this.audio.el.currentTime >= this.audio.dur - 0.05) this.seekTo(0);
      try { await this.audio.el.play(); } catch (e) {}
      this.setActivePane("audio", false);
    } else {
      try { this.audio.el.pause(); } catch (e) {}
    }
    this.renderTransport();
    this.refreshAudioMsg();
  }
  renderTransport() {
    const r = this.refs;
    if (!r || !r.auPlay) return;
    const a = this.audio;
    const playing = !!(a && a.el && !a.el.paused);
    r.auPlay.textContent = playing ? "❚❚" : "▶";
    r.auPlay.classList.toggle("playing", playing);
    if (r.btnEdPlay) {
      r.btnEdPlay.textContent = playing ? "❚❚" : "▶";
      r.btnEdPlay.title = this.T("auPlayTip");
    }
    const t = a ? (a.el.currentTime || 0) : 0;
    const d = a ? (a.dur || 0) : 0;
    r.auTime.innerHTML = "<b>" + lrFmtTime(t) + "</b> / " + lrFmtTime(d) +
      " <span style=\"opacity:.65\">/ −" + lrFmtTime(Math.max(0, d - t)) + "</span>";
  }
  startAudioRaf() {
    if (this._auRaf) return;
    const tick = () => {
      this._auRaf = requestAnimationFrame(tick);
      if (!this.audio || !this.audio.el) return;
      if (!this.audio.el.paused) {
        this.renderTransport();
        if (this.audioOpen) this.drawWave();
      }
    };
    this._auRaf = requestAnimationFrame(tick);
  }
  refreshAudioMsg() {
    const r = this.refs;
    if (!r || !r.auMsg) return;
    const playing = !!(this.audio && this.audio.el && !this.audio.el.paused);
    const msg = this.audio ? "" : this.T("auNoAudio");
    r.auMsg.innerHTML = "";
    if (msg) {
      const span = document.createElement("span");
      span.className = "lr-auMsgTxt";
      span.textContent = msg;
      r.auMsg.appendChild(span);
      const hint = document.createElement("span");
      hint.className = "lr-auMsgHint";
      hint.textContent = this.T("auDropHint");
      r.auMsg.appendChild(hint);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "tiny lr-auImportBtn lr-auMsgBtn";
      b.textContent = this.T("auImportBtn");
      b.title = this.T("auImportTip");
      b.addEventListener("mousedown", e => e.preventDefault());
      b.addEventListener("click", e => { e.preventDefault(); e.stopPropagation(); this.pickAudioToImport(); });
      r.auMsg.appendChild(b);
    }
    r.auMsg.style.display = msg ? "" : "none";
    r.auMsg.style.pointerEvents = msg ? "auto" : "none";
    if (r.auName) {
      r.auName.textContent = this.audio ? this.audio.name : "";
      r.auName.title = this.audio ? this.audio.path : "";
    }
    this.renderAudioMode();
  }

  /* ── active pane: audio ⇄ editor (Tab / ` — same model as the original plugin) ── */
  setActivePane(pane, withSync) {
    const goingAudio = (pane === "audio");
    const r = this.refs;
    let changed = false;

    /* play on the way in, pause on the way out — only when “play/pause on switch” is on */
    if (withSync && this.auPaneSync && this.audio && this.audio.dur) {
      if (goingAudio) {
        if (this.audio.el.paused) { try { this.audio.el.play(); } catch (e) {} changed = true; }
      } else if (!this.audio.el.paused) {
        try { this.audio.el.pause(); } catch (e) {}
        changed = true;
      }
    }

    if (goingAudio && !this.audioOpen) this.setAudioOpen(true, true);
    this.activePane = goingAudio ? "audio" : "editor";
    if (!goingAudio && withSync) {
      try {
        if (this.docEdit) this.focusFinalUnit(this.curLoaded || this.curKey);
        else if (r && r.ed && document.activeElement !== r.ed) r.ed.focus({ preventScroll: true });
      } catch (e) {}
    }
    this.updatePaneUI();
    this.renderTransport();
    if (changed) this.toast(this.T(goingAudio ? "auSwitchedPlaying" : "auSwitchedPaused"));
  }

  toggleActivePane() {
    const goingAudio = this.activePane !== "audio";
    this.setActivePane(goingAudio ? "audio" : "editor", true);
    this.toast(this.T(goingAudio ? "auAudioActive" : "auEditorActive"));
  }

  updatePaneUI() {
    const r = this.refs;
    if (!r) return;
    const audio = this.activePane === "audio";
    if (r.audioDock) r.audioDock.classList.toggle("active", audio);
    if (r.auPaneBtn) {
      r.auPaneBtn.textContent = audio ? this.T("auPaneAudio") : this.T("auPaneEditor");
      r.auPaneBtn.title = this.T("auPaneTip");
      r.auPaneBtn.classList.toggle("on", audio);
    }
    if (r.editorPane) r.editorPane.classList.toggle("lr-paneActive", !audio);
    if (this.rootEl) this.rootEl.classList.toggle("lr-auPane", audio);
  }

  /* ── per-unit timestamps ── */
  audioMarkChipHTML(k) {
    if (this.plugin.settings.audioMarks === false) return "";
    const t = this.audioMarks ? this.audioMarks[k] : null;
    const has = typeof t === "number";
    return '<button type="button" class="lr-audioMark' + (has ? " has" : "") + '" data-mark="' + esc(k) + '" title="' +
      esc(has ? this.T("auMarkHasTip") : this.T("auMarkTip")) + '">' +
      '<span class="ic">⏱</span>' + (has ? '<span class="tm">' + lrFmtTimeFull(t) + "</span>" : "") + "</button>";
  }
  collectAudioMarks() {
    if (!this.DATA || !this.audioMarks) return;
    this.ORDER.forEach(k => {
      const el = this.unitEls[k] || (this.rootEl && this.rootEl.querySelector('.lr-unit[data-key="' + k + '"]'));
      if (!el) return;
      const chip = el.querySelector(".lr-audioMark");
      if (!chip) return;
      if (this.plugin.settings.audioMarks === false) { chip.remove(); return; }
      const t = this.audioMarks[k];
      const has = typeof t === "number";
      chip.classList.toggle("has", has);
      chip.innerHTML = '<span class="ic">⏱</span>' + (has ? '<span class="tm">' + lrFmtTimeFull(t) + "</span>" : "");
      chip.title = has ? this.T("auMarkHasTip") : this.T("auMarkTip");
    });
  }
  setAudioMark(k) {
    if (!this.audio || !this.audio.el || !this.audio.dur) { this.toast(this.T("auNoAudio")); return; }
    const t = this.audio.el.currentTime || 0;
    this.audioMarks[k] = Math.round(t * 100) / 100;
    this.collectAudioMarks();
    this.drawWave();
    this.triggerSave();
    this.toast(this.T("auMarkSetToast")(lrFmtTimeFull(t)));
  }
  clearAudioMark(k) {
    if (this.audioMarks && this.audioMarks[k] !== undefined) {
      delete this.audioMarks[k];
      this.collectAudioMarks();
      this.drawWave();
      this.triggerSave();
      this.toast(this.T("auMarkClearedToast"));
    }
  }
  jumpAudioMark(k) {
    const t = this.audioMarks ? this.audioMarks[k] : null;
    if (typeof t !== "number") return false;
    if (!this.audioOpen) this.setAudioOpen(true, true);
    this.seekTo(t);
    return true;
  }
  markCurrentUnit() {
    const k = this.curLoaded || this.curKey;
    if (!k) return;
    this.setAudioMark(k);
  }
  handleAudioMarkClick(e) {
    const chip = e.target.closest ? e.target.closest(".lr-audioMark") : null;
    if (!chip) return false;
    const k = chip.dataset.mark;
    e.preventDefault();
    e.stopPropagation();
    if (e.altKey || e.metaKey) { this.clearAudioMark(k); return true; }
    if (!this.jumpAudioMark(k)) this.setAudioMark(k);
    return true;
  }

  applyDiffReplace(rep) {
    if (!rep || !rep.unitKey) return;
    if (this.curLoaded !== rep.unitKey) {
      this.setFocus(rep.unitKey, { noScroll: true, force: true });
    }
    const ed = this.refs.ed;
    const cur = rep.baseText;
    const before = cur.slice(0, rep.s), after = cur.slice(rep.e);
    let ins = rep.replacement;
    if (rep.s === rep.e && !this.charMode) {
      let cleanIns = rep.replacement;
      const pMatch = cleanIns.match(/[.,;:!?؟،؛»"')\]}—–]+$/);
      if (pMatch && after.startsWith(pMatch[0])) cleanIns = cleanIns.slice(0, -pMatch[0].length);
      const pre = (before && !/\s$/.test(before) && !/[«"(\[{—–]$/.test(before)) ? " " : "";
      const post = (after && !/^\s/.test(after) && !/^[.,;:!?؟،؛»"')\]}—–]/.test(after)) ? " " : "";
      ins = pre + cleanIns + post;
    }
    const nextVal = before + ins + after;
    this.programmatic = true;
    ed.value = nextVal;
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    this.programmatic = false;
    try { window.getSelection().removeAllRanges(); } catch (e) {}
    if (this.docEdit) this.focusFinalUnit(rep.unitKey);
    else ed.focus();
    const pos = (before + ins).length;
    try { ed.setSelectionRange(pos, pos); this.edSel = { s: pos, e: pos }; } catch (e) {}
    this.syncEdPin();
    const clip = str => str.length > 26 ? str.slice(0, 24) + "…" : str;
    const msg = rep.oldText
      ? this.T("diffReplacedToast")(clip(rep.oldText), clip(rep.replacement))
      : this.T("diffInsertedToast")(clip(rep.replacement));
    this.toast(msg, { label: this.T("revertAction"), fn: () => this.undoText() });
  }

  swapIntoEditor(text) {
    if (!this.curLoaded || !text) return;
    const ed = this.refs.ed, val = ed.value;
    const s0 = Math.min(this.edSel.s, val.length), e0 = Math.min(this.edSel.e, val.length);
    const collapsed = (s0 === e0);
    const before = val.slice(0, s0), after = val.slice(e0);
    const pre = before && !/\s$/.test(before) ? " " : "";
    const post = after && !/^\s/.test(after) ? " " : "";
    const ins = pre + text + post;
    this.programmatic = true;
    ed.value = before + ins + after;
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    this.programmatic = false;
    if (this.docEdit) this.focusFinalUnit(this.curLoaded);
    else ed.focus();
    const pos = (before + ins).length;
    try { ed.setSelectionRange(pos, pos); this.edSel = { s: pos, e: pos }; } catch (e) {}
    this.syncEdPin();
    this.toast(collapsed ? this.T("insertedCursor") : this.T("replacedSel"));
  }

  insertIntoEditor(text) {
    if (!this.curLoaded || !text) return;
    const ed = this.refs.ed, val = ed.value;
    const pre = val && !/\s$/.test(val) ? " " : "";
    const nextVal = val + pre + text;
    this.programmatic = true;
    ed.value = nextVal;
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    this.programmatic = false;
    if (this.docEdit) this.focusFinalUnit(this.curLoaded);
    else ed.focus();
    const pos = nextVal.length;
    try { ed.setSelectionRange(pos, pos); this.edSel = { s: pos, e: pos }; } catch (e) {}
    this.syncEdPin();
    ed.scrollTop = ed.scrollHeight;
    this.toast(this.T("insertedEnd"));
  }
}

/* ───────── Chapter Folder Picker Modal (Command Palette / Ribbon Icon) ───────── */
class ChapterPickerModal extends Modal {
  constructor(app, plugin) {
    super(app);
    this.plugin = plugin;
  }
  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Open Chapter Folder in Comparative Editor" });

    const chapters = [];
    const walk = folder => {
      const res = scanChapterFolder(folder, this.plugin.settings.finalSuffix);
      if (res.valid || res.existingProj) {
        chapters.push({ folder, ...res });
      }
      for (const ch of folder.children || []) {
        if (ch instanceof TFolder) walk(ch);
      }
    };
    walk(this.app.vault.getRoot());

    if (!chapters.length) {
      contentEl.createEl("p", {
        text: "No chapter folders found yet. Put base.md (plus original.md and any variant .md/.txt files) in a folder and try again."
      });
      return;
    }

    const list = contentEl.createDiv({ cls: "lr-folder-list" });
    chapters.forEach(c => {
      const row = list.createDiv({ cls: "lr-folder-item" });
      const left = row.createDiv();
      left.createEl("strong", { text: c.folder.path === "/" ? "(Vault root)" : c.folder.path });
      const models = ["BASE"].concat(c.previewNames || []).join(" · ");
      left.createDiv({
        cls: "meta",
        text: (c.existingProj ? "Resume " + c.existingProj.name + "  |  " : "New project  |  ") + models
      });
      row.onclick = async () => {
        this.close();
        await this.plugin.openChapterFolder(c.folder);
      };
    });
  }
}

/* ───────── Audio file picker (chapter folder) ───────── */
class AudioPickerModal extends Modal {
  constructor(app, files, onPick) {
    super(app);
    this.files = files || [];
    this.onPick = onPick;
  }
  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "Audio file for this chapter" });
    const list = contentEl.createDiv({ cls: "lr-folder-list" });
    this.files.forEach(f => {
      const row = list.createDiv({ cls: "lr-folder-item" });
      const left = row.createDiv();
      left.createEl("strong", { text: f.name });
      left.createDiv({ cls: "meta", text: f.path });
      row.onclick = () => { this.close(); this.onPick(f); };
    });
  }
  onClose() { this.contentEl.empty(); }
}

/* ───────── Plugin Settings Tab ───────── */
class LexReviewSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }
  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "Comparative Editor Settings" });

    new Setting(containerEl)
      .setName("Interface language / لغة الواجهة")
      .setDesc("Controls UI labels only. Document direction (LTR or RTL, any language) is always automatic per paragraph.")
      .addDropdown(d => d
        .addOption("en", "English")
        .addOption("ar", "العربية")
        .setValue(this.plugin.settings.uiLang)
        .onChange(async v => {
          this.plugin.settings.uiLang = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViewsLang();
        }));

    new Setting(containerEl)
      .setName("Theme / المظهر")
      .setDesc("Light paper or dark slate theme inside Comparative Editor (can also be toggled anytime with ☾ / ☀ in the header).")
      .addDropdown(d => d
        .addOption("light", "Light (☀)")
        .addOption("dark", "Dark (☾)")
        .setValue(this.plugin.settings.theme)
        .onChange(async v => {
          this.plugin.settings.theme = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViewsLang();
        }));

    new Setting(containerEl)
      .setName("Word Diffs on by default")
      .setDesc("Automatically enable Word Diffs when opening a chapter in Comparative Editor.")
      .addToggle(t => t
        .setValue(this.plugin.settings.defaultWordDiffs !== false)
        .onChange(async v => {
          this.plugin.settings.defaultWordDiffs = v;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Live-sync <chapter>_FINAL.md")
      .setDesc("Automatically create the merged Markdown note from BASE the first time you open a chapter, then update it as you edit. Reopening never overwrites an existing _FINAL.md with BASE — your manual edits to that note are loaded back into the editor.")
      .addToggle(t => t
        .setValue(this.plugin.settings.autoSyncFinalMd)
        .onChange(async v => {
          this.plugin.settings.autoSyncFinalMd = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViewsLang();
        }));

    new Setting(containerEl)
      .setName("Final Markdown filename suffix")
      .setDesc("Appended to the chapter folder name (e.g. 07_02_FINAL.md).")
      .addText(t => t
        .setPlaceholder("_FINAL.md")
        .setValue(this.plugin.settings.finalSuffix)
        .onChange(async v => {
          this.plugin.settings.finalSuffix = v.trim() || "_FINAL.md";
          await this.plugin.saveSettings();
        }));

    /* ───────────── Audio ───────────── */
    containerEl.createEl("h3", { text: "Audio" });
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Drop the source audio (mp3, wav, m4a, ogg, flac, aac, opus, webm…) in the same chapter folder as base.md — it is picked up automatically. The 🎧 button in the header shows or hides the waveform dock."
    });

    new Setting(containerEl)
      .setName("Preferred audio file")
      .setDesc("Optional. Leave empty to auto-pick: the audio named like the chapter first, then the first audio file in the folder.")
      .addText(t => t
        .setPlaceholder("interview.mp3")
        .setValue(this.plugin.settings.audioFileName || "")
        .onChange(async v => {
          this.plugin.settings.audioFileName = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Skip step (seconds)")
      .setDesc("How far the « » buttons and the ← → keys jump. Shift multiplies it by 5.")
      .addText(t => t
        .setValue(String(this.plugin.settings.audioSkipSeconds || 5))
        .onChange(async v => {
          const n = parseFloat(v);
          if (isFinite(n) && n > 0) {
            this.plugin.settings.audioSkipSeconds = n;
            await this.plugin.saveSettings();
          }
        }));

    new Setting(containerEl)
      .setName("Default playback speed")
      .setDesc("Starting speed each time a chapter opens (switchable in the dock too).")
      .addDropdown(d => {
        [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].forEach(v => d.addOption(String(v), v + "×"));
        d.setValue(String(this.plugin.settings.audioSpeed || 1));
        d.onChange(async v => {
          this.plugin.settings.audioSpeed = parseFloat(v) || 1;
          await this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Start in Text + audio mode")
      .setDesc("On: the audio area (waveform + transport) is shown when a chapter opens. Off: chapters start in Text only — the whole area goes to the editor, useful on a small screen. Switch anytime with the header button (Text + audio / Text only) or the A key.")
      .addToggle(t => t
        .setValue(this.plugin.settings.audioDockOpen !== false)
        .onChange(async v => {
          this.plugin.settings.audioDockOpen = v;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Start in Document layout")
      .setDesc("On: the left pane is the editable Final document (cards stay on the other side). Off: classic layout with the unit editor above a read-only Final preview. Switch anytime with the header button (Document / Unit editor) or the D key. Works in both Text only and Text + audio.")
      .addToggle(t => t
        .setValue(!!this.plugin.settings.docEditLayout)
        .onChange(async v => {
          this.plugin.settings.docEditLayout = v;
          await this.plugin.saveSettings();
          this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach(leaf => {
            if (leaf.view && typeof leaf.view.setDocEdit === "function") leaf.view.setDocEdit(v, false);
          });
        }));

    new Setting(containerEl)
      .setName("Play/pause on switch (audio ⇄ editor)")
      .setDesc("Tab (or `) switches the active pane: going to the audio plays it if it was paused, going back to the editor pauses it. Turn this off and pane switches never touch playback — also switchable in the dock.")
      .addToggle(t => t
        .setValue(this.plugin.settings.audioPaneSync !== false)
        .onChange(async v => {
          this.plugin.settings.audioPaneSync = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViewsLang();
        }));

    new Setting(containerEl)
      .setName("Per-unit timestamps (⏱ chips)")
      .setDesc("Show a ⏱ chip on every unit so you can bookmark it at the current audio position and jump back later.")
      .addToggle(t => t
        .setValue(this.plugin.settings.audioMarks !== false)
        .onChange(async v => {
          this.plugin.settings.audioMarks = v;
          await this.plugin.saveSettings();
          this.plugin.refreshAllViewsLang();
        }));

    const help = containerEl.createDiv();
    help.style.marginTop = "14px";
    help.style.fontSize = "12.5px";
    help.innerHTML =
      "<b>Audio keys (view focused)</b><br>" +
      "<code>Space</code> play / pause · <code>←</code> <code>→</code> skip by the step (<code>Shift</code> = 5×) · <code>Home</code> / <code>End</code> start / end<br>" +
      "<code>Tab</code> / <code>`</code> switch pane (audio ⇄ editor, with play/pause on switch) · <code>L</code> loop · <code>A</code> collapse the dock · <code>D</code> document/unit layout<br>" +
      "<code>−</code> / <code>=</code> zoom the waveform · <code>M</code> timestamp the current unit<br>" +
      "Mouse: click or drag anywhere on the waveform to scrub (also while playing) · wheel over it to zoom.<br><br>" +
      "<b>Chapter folder</b><br>" +
      "<code>base.md</code> — the text you review (already in Comparative Editor)<br>" +
      "<code>original.md</code>, <code>deepl.md</code>, <code>claude.md</code> … — variants (unchanged)<br>" +
      "<code>chapter.mp3</code> / <code>.wav</code> / <code>.m4a</code> — the audio for this chapter (same folder as base.md)<br><br>" +
      "<b>No audio in the folder?</b> Use the 📥 button in the dock, the “Import audio…” button in the empty " +
      "waveform, or just drag a file onto the waveform — Comparative Editor copies it into the chapter folder for you " +
      "(never overwriting an existing file).";
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   Main Plugin Entry
   ═══════════════════════════════════════════════════════════════════════════ */
class LexReviewPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());

    this.registerView(VIEW_TYPE, leaf => new LexReviewView(leaf, this));
    this.registerExtensions(["lexreview"], VIEW_TYPE);

    // Ribbon icon on Obsidian's left sidebar
    this.addRibbonIcon("columns", "Open Chapter in Comparative Editor", () => {
      new ChapterPickerModal(this.app, this).open();
    });

    // Command palette: pick any chapter folder
    this.addCommand({
      id: "open-chapter-picker",
      name: "Open chapter folder…",
      callback: () => new ChapterPickerModal(this.app, this).open()
    });

    // Command palette: open the folder of the currently active note directly
    this.addCommand({
      id: "open-active-note-folder",
      name: "Review current note's chapter folder",
      checkCallback: checking => {
        const af = this.app.workspace.getActiveFile();
        const folder = af ? af.parent : null;
        if (!folder) return false;
        const { valid, existingProj } = scanChapterFolder(folder, this.settings.finalSuffix);
        if (!valid && !existingProj) return false;
        if (!checking) this.openChapterFolder(folder);
        return true;
      }
    });

    // Right-click menu on any folder or source .md file in Obsidian's File Explorer
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, abstractFile) => {
        let folder = null;
        if (abstractFile instanceof TFolder) folder = abstractFile;
        else if (abstractFile instanceof TFile && abstractFile.parent) {
          if (abstractFile.extension === "lexreview") return; // already opens natively
          if (!isIgnoredFile(abstractFile.name, this.settings.finalSuffix)) folder = abstractFile.parent;
        }
        if (!folder) return;
        const { valid, existingProj } = scanChapterFolder(folder, this.settings.finalSuffix);
        if (!valid && !existingProj) return;

        menu.addItem(item => {
          item
            .setTitle(existingProj ? "Resume in Comparative Editor" : "Open Chapter in Comparative Editor")
            .setIcon("columns")
            .onClick(() => this.openChapterFolder(folder));
        });
      })
    );

    this.addSettingTab(new LexReviewSettingTab(this.app, this));
  }

  async openChapterFolder(folder) {
    const { existingProj } = scanChapterFolder(folder, this.settings.finalSuffix);

    let projFile = existingProj;
    if (!projFile) {
      const res = await readFolderDocs(this.app.vault, folder, this.settings.finalSuffix);
      if (!res) {
        new Notice("Folder needs base.md plus at least one variant file (or original.md).");
        return;
      }
      const { docs, found } = res;
      const stem = deriveChapterStem(folder, found[BASE]);
      const projPath = normalizePath((folder.path && folder.path !== "/" ? folder.path + "/" : "") + stem + ".lexreview");
      const lang = (this.settings.uiLang === "ar") ? "ar" : "en";
      const aligned = buildData(docs, k => I18N[lang][k]);

      const initialObj = {
        v: 1,
        kind: "lexreview-project",
        chapterStem: stem,
        docs,
        choice: {},
        edits: {},
        confirmed: {},
        pending: {},
        cur: null,
        title: aligned.title,
        edw: "42%",
        edh: "56%"
      };
      projFile = await this.app.vault.create(projPath, JSON.stringify(initialObj, null, 1));
    }

    const leaf = this.app.workspace.getLeaf(false);
    await leaf.openFile(projFile);
  }

  refreshAllViewsLang() {
    this.app.workspace.getLeavesOfType(VIEW_TYPE).forEach(leaf => {
      if (leaf.view && typeof leaf.view.applyUILang === "function") {
        leaf.view.applyUILang();
      }
    });
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

module.exports = LexReviewPlugin;
