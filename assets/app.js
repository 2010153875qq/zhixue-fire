import {
  APP_KEY, BACKUP_KEY, LEGACY_KEYS, SCOPES, addVisibleSeconds, dayKey, drawIds,
  emptyState, formatClock, isMastered, manualWrong, migrateLegacy, normalizeRule,
  paperExpired, poolOf,   recordAttempt, ruleText, scorePaper, searchQuestions, shuffle,
  submissionStatus
} from "./logic.js";

const RELEASE = "20261205-5";
const app = document.querySelector("#app");
let bank = null;
let state = null;
let route = "home";
let usingLocalBank = false;
let loadError = "";
let latest = false;
let cardOpen = false;
let focusId = "";
let recordCursor = 0;
let recordFilter = "all";
let recordKind = "all";
let wrongView = "active";
let wrongType = "";
let favType = "";
let favSource = "";
let searchQuery = "";
let draft = { scope: "all", count: "50", countCustom: "30", minutes: "60", minutesCustom: "45", computer: false, order: "seq" };
let lastTick = Date.now();
let saveClock = 0;
let toastTimer = 0;

const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const stemHtml = value => String(value ?? "").split(/<br\s*\/?>/gi).map(esc).join("<br>");
const go = name => { location.hash = "#/" + name; };
const toast = message => {
  let node = document.querySelector(".toast");
  if (!node) { node = document.createElement("div"); node.className = "toast"; document.body.append(node); }
  node.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 3200);
};

function save() {
  try {
    localStorage.setItem(APP_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    try {
      const lighter = { ...state, records: state.records.slice(0, 10).map(record => ({ ...record, questions: {} })) };
      localStorage.setItem(APP_KEY, JSON.stringify(lighter));
      toast("存储空间紧张，已保留成绩，并精简了较早的题目快照。");
      return true;
    } catch (again) {
      toast("浏览器没能保存学习记录，请尽快到「数据」页导出。");
      return false;
    }
  }
}

function backupLegacy() {
  if (localStorage.getItem(BACKUP_KEY)) return;
  const snap = { at: new Date().toISOString(), keys: {} };
  for (const key of LEGACY_KEYS) {
    const raw = localStorage.getItem(key);
    if (raw != null) snap.keys[key] = raw;
  }
  try { localStorage.setItem(BACKUP_KEY, JSON.stringify(snap)); }
  catch (error) {
    delete snap.keys["fire-study-v2-imported"];
    try { localStorage.setItem(BACKUP_KEY, JSON.stringify(snap)); } catch (again) { /* 备份失败时不改动原键 */ }
  }
}

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || "null"); }
  catch (error) { return null; }
}

function indexBank(payload) {
  const questions = payload.questions || [];
  return { ...payload, questions, byId: new Map(questions.map(question => [question.id, question])) };
}

function questionOf(id) {
  return bank?.byId.get(id) || null;
}

function currentQuestion() {
  if (route === "practice" && state.practice) return questionOf(state.practice.ids[state.practice.index]);
  if (route === "take" && state.paper && !state.paper.submittedAt) return questionOf(state.paper.ids[state.paper.index]);
  if (route === "question") return questionOf(focusId);
  return null;
}

function parseRoute() {
  const [name, arg] = (location.hash.replace(/^#\/?/, "") || "home").split("/");
  const known = ["home", "practice", "train", "exam", "take", "result", "plan", "wrong", "fav", "search", "stats", "records", "record", "data", "more", "question"];
  route = known.includes(name) ? name : "home";
  if (route === "record") recordCursor = Number(arg) || 0;
  if (route === "question") focusId = decodeURIComponent(arg || "");
}

function navIcon(name) {
  const paths = {
    home: '<path d="M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5.2v-6.2H10.2V21H5a1 1 0 0 1-1-1z"/>',
    practice: '<path d="M7 3.8h7.1L19 8.4V20a1.4 1.4 0 0 1-1.4 1.4H8.4A1.4 1.4 0 0 1 7 20V5.2A1.4 1.4 0 0 1 8.4 3.8z"/><path d="M13.8 3.8V8.2H18.4" fill="none" stroke="currentColor" stroke-width="1.6"/>',
    wrong: '<path d="M6 4.2h12v15.2l-6-3.1-6 3.1z"/>',
    stats: '<path d="M5 19.2V11h3.2v8.2zM10.4 19.2V6.8h3.2v12.4zM15.8 19.2v-6.4H19v6.4z"/>',
    more: '<circle cx="6" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="18" cy="12" r="1.7"/>'
  };
  return `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ""}</svg>`;
}

function navButton(id, label, active = route === id, icon = "") {
  return `<button type="button" data-go="${id}" class="${active ? "active" : ""}"${active ? ' aria-current="page"' : ""}>${icon}${label}</button>`;
}

function bottomCurrent() {
  if (route === "home") return "home";
  if (route === "practice" || route === "train" || (route === "take" && state.paper?.kind === "train")) return "practice";
  if (route === "wrong") return "wrong";
  if (route === "stats") return "stats";
  return "more";
}

function shell(content) {
  const paper = state.paper && !state.paper.submittedAt ? state.paper : null;
  const examLive = paper && paper.kind !== "train";
  const version = latest ? `<div class="banner">${examLive ? "网站有新版本。考试进行中，不会自动刷新。交卷后可以再更新。" : "网站有新版本。刷新后才会用到新题库。考试或训练进行中时不会强制刷新。"} ${examLive ? "" : '<button class="primary" type="button" data-act="reload">刷新页面</button>'}</div>` : "";
  const live = paper ? `<div class="banner quiet">有未交卷的${paper.kind === "train" ? "模拟训练" : "模拟考试"}。${paper.deadline ? "限时按实际时间继续走，离开页面也会扣时。" : "这次不限时。"} <button class="primary" type="button" data-go="take">继续答题</button></div>` : "";
  const local = usingLocalBank ? `<div class="banner">当前用的是这台浏览器导入的题库，不是公开网页上的题库。</div>` : "";
  const bottom = bottomCurrent();
  return `<header class="top"><div class="brand"><img class="mascot" src="assets/mascot.svg" alt="小政"><div><h1>智学消防</h1><p>中级监控刷题 · 小政陪你刷题</p></div></div>
    ${textSizeControl("text-size-bar")}
    <nav class="nav" aria-label="页面">${[
      ["home", "首页"], ["practice", "练习"], ["train", "训练"], ["exam", "考试"], ["wrong", "错题"],
      ["fav", "收藏"], ["search", "搜题"], ["stats", "统计"], ["records", "记录"], ["plan", "计划"], ["data", "数据"]
    ].map(([id, label]) => navButton(id, label)).join("")}</nav></header>
    ${route === "practice" || route === "take" ? "" : textSizeControl("text-size-float")}
    ${version}${local}${route === "take" ? "" : live}${content}
    <footer class="footer">学习记录只在当前浏览器，不会自动同步到其他设备。<br>
    平板和手机可以在浏览器菜单里选择「安装应用」或「添加到主屏幕」。<br>
    github.io 在中国大陆可能访问不稳，这里没有国内 CDN。<br>
    <a href="https://2010153875qq.github.io/zhixue/">返回综合学习站</a> · <a href="liuzhipeng/">刘志鹏大帅哥</a> · <a href="study/">旧版 41 题页面</a></footer>
    <nav class="bottom-nav" aria-label="底部导航">${[
      ["home", "题库", "home"], ["practice", "刷题", "practice"], ["wrong", "错题", "wrong"], ["stats", "统计", "stats"], ["more", "更多", "more"]
    ].map(([id, label, icon]) => navButton(id, label, bottom === id, navIcon(icon))).join("")}</nav>`;
}

function entryButton({ go, scope, computer, title, text, count, tone, mark }) {
  const attrs = [`data-go="${go}"`];
  if (scope) attrs.push(`data-scope="${scope}"`);
  if (computer != null) attrs.push(`data-computer="${computer}"`);
  return `<button class="entry tone-${tone}" type="button" ${attrs.join(" ")}><span class="entry-mark" aria-hidden="true">${mark}</span><span class="entry-body"><b>${title}</b><small>${text}</small></span>${count == null ? "" : `<span class="entry-count">${count}</span>`}</button>`;
}

function counts() { return bank.meta.counts; }

function home() {
  const c = counts();
  const today = state.stats.daily[dayKey()] || { answers: 0, seconds: 0 };
  const answers = today.answers || 0;
  const knownCorrect = Number.isFinite(today.correct) ? today.correct : null;
  const accuracy = answers && knownCorrect != null ? Math.round(knownCorrect / answers * 100) : null;
  const minutes = Math.floor((today.seconds || 0) / 60);
  const planPct = state.plan.questions ? Math.min(100, Math.round(answers / state.plan.questions * 100)) : 0;
  const practice = state.practice;
  const banks = [
    entryButton({ go: "practice", scope: "all", title: "综合题库", text: "不含押题", count: c.comprehensive, tone: "blue", mark: "综" }),
    entryButton({ go: "practice", scope: "single", title: "单选题库", text: "单项选择", count: c.single, tone: "blue", mark: "单" }),
    entryButton({ go: "practice", scope: "multiple", title: "多选题库", text: "选全才算对", count: c.multiple, tone: "coral", mark: "多" }),
    entryButton({ go: "practice", scope: "judge", title: "判断题库", text: "正确或错误", count: c.judge, tone: "green", mark: "判" }),
    entryButton({ go: "practice", scope: "predict", title: "押题试卷", text: `单选 ${c.predictSingle} + 多选 ${c.predictMultiple}`, count: c.predict, tone: "amber", mark: "押" })
  ].join("");
  const modes = [
    entryButton({ go: "train", title: "模拟训练", text: "交卷后再看解析", tone: "blue", mark: "练" }),
    entryButton({ go: "exam", computer: "0", title: "模拟考试", text: "做题时不显示答案", tone: "ink", mark: "考" }),
    entryButton({ go: "exam", computer: "1", title: "模拟机考", text: "宽屏题目区和答题卡", tone: "blue", mark: "机" }),
    entryButton({ go: "plan", title: "计划", text: `每天 ${state.plan.questions} 题 · ${state.plan.minutes} 分钟`, tone: "amber", mark: "计" }),
    entryButton({ go: "wrong", title: "错题本", text: "按题型回看错题", count: Object.keys(state.wrong).length, tone: "coral", mark: "错" }),
    entryButton({ go: "fav", title: "收藏", text: "星标过的题目", count: Object.keys(state.favorites).length, tone: "coral", mark: "藏" }),
    entryButton({ go: "search", title: "搜题", text: "题干或选项", tone: "blue", mark: "搜" }),
    entryButton({ go: "stats", title: "统计", text: "正确率、掌握和时长", tone: "green", mark: "统" })
  ].join("");
  return shell(`<section class="hero"><div class="hero-head"><div><p class="eyebrow">今天也练一点</p><h2>小政陪你刷题</h2></div><img class="mascot mascot-live" src="assets/mascot.svg" alt=""></div><p class="hero-lead">综合题库 ${c.comprehensive} 道。单选 ${c.single}、多选 ${c.multiple}、判断 ${c.judge}。押题试卷另有 ${c.predict} 道，不要把两边加在一起当成 ${c.entries} 道全新题。</p><div class="stat-row"><article class="stat-chip"><b>${answers}</b><span>今日作答</span><small>目标 ${state.plan.questions} 题</small></article><article class="stat-chip"><b>${accuracy == null ? "—" : accuracy + "%"}</b><span>今日答对率</span><small>答对 ${knownCorrect == null ? "—" : knownCorrect} 次</small></article><article class="stat-chip"><b>${minutes}</b><span>学习分钟</span><small>目标 ${state.plan.minutes} 分钟</small></article><article class="stat-chip"><b>${planPct}%</b><span>今日计划</span><small>${answers} / ${state.plan.questions} 题</small></article></div><div class="progress-block"><div class="progress-label"><span>今日题量</span><strong>${answers} / ${state.plan.questions}</strong></div><div class="progress" role="progressbar" aria-valuenow="${planPct}" aria-valuemin="0" aria-valuemax="100" aria-label="今日计划进度"><span style="width:${planPct}%"></span></div></div><p class="muted">今日已答 ${answers} / ${state.plan.questions} 次 · 页面学习 ${minutes} / ${state.plan.minutes} 分钟</p><div class="actions">${practice ? '<button class="primary" type="button" data-go="practice">继续练习</button>' : '<button class="primary" type="button" data-go="practice">开始练习</button>'}<button class="ghost" type="button" data-go="train">模拟训练</button><button class="ghost" type="button" data-go="exam">模拟考试</button></div></section>
    <h3 class="section-title">题库</h3><div class="entry-grid banks">${banks}</div>
    <h3 class="section-title">练习</h3><div class="entry-grid modes">${modes}</div>
    <section class="note"><strong>重复关系</strong><p>押题与综合题库原文完全相同 ${c.exactRaw} 道。题干原文相同、选项有差异 ${c.stemIdenticalOptionDiff} 道（其中只差标点或温度符号的 ${c.cosmetic} 道合并掌握量，用字或选项数量不同的分开统计）。另有 ${c.normalized} 道去掉空白和标点后相同。按「完全相同 + 题干相同但选项不同」计算，押题独有 ${c.predictOnlyStrict} 道。待核实 ${c.pending} 道。无解析 ${c.noExplanation} 道，页面写「暂无解析」。</p></section>`);
}

function more() {
  const items = [
    entryButton({ go: "train", title: "模拟训练", text: "交卷后再看解析", tone: "blue", mark: "练" }),
    entryButton({ go: "exam", computer: "0", title: "模拟考试", text: "做题时不显示答案", tone: "ink", mark: "考" }),
    entryButton({ go: "exam", computer: "1", title: "模拟机考", text: "宽屏题目区和答题卡", tone: "blue", mark: "机" }),
    entryButton({ go: "plan", title: "学习计划", text: "每天题量和时长", tone: "amber", mark: "计" }),
    entryButton({ go: "fav", title: "收藏夹", text: "星标过的题目", tone: "coral", mark: "藏" }),
    entryButton({ go: "search", title: "搜题", text: "题干或选项", tone: "blue", mark: "搜" }),
    entryButton({ go: "stats", title: "学习统计", text: "正确率、掌握和时长", tone: "green", mark: "统" }),
    entryButton({ go: "records", title: "做题记录", text: "训练、考试和日常练习", tone: "ink", mark: "录" }),
    entryButton({ go: "data", title: "数据与更新", text: "导入导出，只存在本机", tone: "ink", mark: "数" })
  ].join("");
  return shell(`<h2 class="section-title">更多</h2><section class="card text-size-card"><h2>文字大小</h2><p class="muted">题干、选项和解析会一起变。刷题、模拟训练、模拟考试和模拟机考都用这个大小。</p>${textSizeControl()}</section><div class="entry-grid">${items}</div>`);
}

const TEXT_SIZE_KEY = "zhixue-fire-text-size";
const TEXT_SIZES = [["sm", "小"], ["md", "中"], ["lg", "大"]];
let textSize = "md";

function loadTextSize() {
  try {
    const value = localStorage.getItem(TEXT_SIZE_KEY);
    textSize = TEXT_SIZES.some(([id]) => id === value) ? value : "md";
  } catch (error) {
    textSize = "md";
  }
  document.documentElement.dataset.textSize = textSize;
}

function setTextSize(value) {
  if (!TEXT_SIZES.some(([id]) => id === value)) return;
  textSize = value;
  document.documentElement.dataset.textSize = textSize;
  try { localStorage.setItem(TEXT_SIZE_KEY, textSize); } catch (error) { /* 记不住时仍先用这一次的大小 */ }
  document.querySelectorAll(".text-size button").forEach(button => {
    const on = button.dataset.value === textSize;
    button.classList.toggle("active", on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function textSizeControl(extra = "") {
  return `<div class="text-size ${extra}" role="group" aria-label="文字大小">${TEXT_SIZES.map(([id, label]) => `<button type="button" data-act="text-size" data-value="${id}" class="${textSize === id ? "active" : ""}" aria-pressed="${textSize === id ? "true" : "false"}">${label}</button>`).join("")}</div>`;
}

function readSizeRow() {
  return `<div class="read-size"><span>文字大小</span>${textSizeControl()}</div>`;
}

function setupPractice() {
  const scopes = SCOPES.map(([id, label]) => `<button type="button" class="chip ${draft.scope === id ? "active" : ""}" data-act="draft" data-key="scope" data-value="${id}">${label}</button>`).join("");
  const orders = [["seq", "顺序"], ["rand", "随机"]].map(([id, label]) => `<button type="button" class="chip ${draft.order === id ? "active" : ""}" data-act="draft" data-key="order" data-value="${id}">${label}</button>`).join("");
  const total = poolOf(bank.questions, draft.scope).length;
  return `<section class="card"><h2>选择题库</h2><div class="actions">${scopes}</div><div class="actions">${orders}</div><p class="muted">这个入口有 ${total} 道题。随机顺序会固定下来，退出后还能回到同一套顺序。</p><button class="primary" type="button" data-act="start-practice">开始</button></section>`;
}

function relationLine(question) {
  const bits = [];
  if (question.relationNote) bits.push(question.relationNote);
  if (question.sameAs?.length) bits.push(`押题试卷 ${question.sameAs.join("、")} 与本题重复，掌握量记在同一道题。`);
  if (question.source === "押题试卷" && question.type === "single" && question.options.join("|") === "正确|错误") bits.push("这道题在押题试卷中标注为单选题，选项是「正确 / 错误」。");
  return bits.length ? `<p class="muted">${bits.map(esc).join("<br>")}</p>` : "";
}

function optionButtons(question, picked, locked, reveal) {
  const answers = new Set((question.answer || []).map(letter => String(letter).toUpperCase()));
  const chosen = new Set((picked || []).map(letter => String(letter).toUpperCase()));
  const showKey = (reveal === "grade" || reveal === "key") && question.scoreable;
  return `<div class="options">${question.options.map((text, index) => {
    const letter = String.fromCharCode(65 + index);
    const selected = chosen.has(letter);
    let mark = selected ? "selected" : "";
    if (showKey && answers.has(letter)) mark += " correct";
    else if (reveal === "grade" && selected) mark += " incorrect";
    return `<button type="button" class="option ${mark}" data-act="pick" data-letter="${letter}" ${locked ? "disabled" : ""}><span class="key">${letter}</span><span>${esc(text)}</span></button>`;
  }).join("")}</div>`;
}

function answerBox(question, status, picked, praise) {
  if (!status) return "";
  if (status === "pending") return `<div class="result pending"><b>待核实</b><p>这道题没能确认答案，不参与自动判分，也不会进入错题本。</p></div>`;
  if (status === "show") {
    const letters = (question.answer || []).join("、");
    const explain = question.explanation ? esc(question.explanation) : "暂无解析";
    return `<div class="result"><b>正确答案：${esc(letters)}</b><p>${question.answerText ? esc(question.answerText) : ""}</p><p>解析：${explain}</p></div>`;
  }
  const letters = (question.answer || []).join("、");
  const explain = question.explanation ? esc(question.explanation) : "暂无解析";
  const title = status === "right" ? "回答正确" : "回答不正确";
  const cheer = praise && (status === "right" || status === "wrong") ? `<p class="praise-line">${esc(praise)}</p>` : "";
  return `<div class="result ${status}">${cheer}<b>${title}</b><p>你的答案：${esc((picked || []).join("、") || "未作答")}　正确答案：${esc(letters)}${question.answerText ? "　" + esc(question.answerText) : ""}</p><p>解析：${explain}</p></div>`;
}

function practicePage() {
  if (!state.practice) return shell(setupPractice());
  const session = state.practice;
  const question = questionOf(session.ids[session.index]);
  if (!question) return shell(`<section class="card"><p>这套练习里的题目找不到了。</p><button class="primary" type="button" data-act="reset-practice">重新选择</button></section>`);
  const picked = session.picks[question.id] || [];
  const revealed = !!session.revealed[question.id];
  const status = revealed ? submissionStatus(question, picked) : "";
  const starred = !!state.favorites[question.id];
  const width = Math.round((session.index + 1) / session.ids.length * 100);
  const sheet = session.ids.length > 60 ? "" : `<div class="sheet" aria-label="题目序号">${session.ids.map((id, index) => `<button type="button" data-act="goto" data-index="${index}" class="${index === session.index ? "current" : ""} ${session.revealed[id] ? "done" : ""}">${index + 1}</button>`).join("")}</div>`;
  return shell(`<article class="question practice-card"><div class="practice-top"><div class="meta"><span class="badge">${esc(question.typeLabel)}</span><span class="badge">${esc(question.source)}</span><span>${esc(question.id)}</span></div><button class="icon-btn fav ${starred ? "on" : ""}" type="button" data-act="fav" aria-pressed="${starred ? "true" : "false"}"><span aria-hidden="true">${starred ? "★" : "☆"}</span>${starred ? "已收藏" : "收藏"}</button></div><div class="progress-block"><div class="progress-label"><span>练习进度</span><strong>${session.index + 1} / ${session.ids.length}</strong></div><div class="progress" role="progressbar" aria-valuenow="${session.index + 1}" aria-valuemin="1" aria-valuemax="${session.ids.length}" aria-label="练习进度"><span style="width:${width}%"></span></div></div><h2 class="stem">${stemHtml(question.stem)}</h2>${relationLine(question)}${readSizeRow()}<p class="muted">${question.type === "multiple" ? "多选题要选全，漏选或错选都算错。选完后点查看答案。" : "点一下选项，马上看对错和解析。"}</p>${optionButtons(question, picked, revealed, revealed && question.scoreable ? "grade" : "")}<div class="actions">${revealed ? '<button class="primary" type="button" data-act="step" data-dir="1">下一题</button><button class="ghost" type="button" data-act="retry">再答一次</button>' : question.type === "multiple" ? '<button class="primary" type="button" data-act="confirm">查看答案</button>' : ""}<button class="ghost" type="button" data-act="speak">朗读</button></div>${answerBox(question, status, picked, session.praise?.[question.id])}</article>
    <div class="qnav"><button class="ghost" type="button" data-act="step" data-dir="-1">上一题</button><label class="field">跳到<input id="jump" inputmode="numeric" value="${session.index + 1}"></label><button class="ghost" type="button" data-act="jump">跳题</button><button class="ghost" type="button" data-act="step" data-dir="1">下一题</button></div>
    ${sheet}<div class="actions"><button class="ghost" type="button" data-act="reset-practice">换一套题</button></div>`);
}

function formFields(kind) {
  const pool = poolOf(bank.questions, draft.scope);
  const usable = pool.filter(question => question.scoreable).length;
  const scopes = SCOPES.map(([id, label]) => `<button type="button" class="chip ${draft.scope === id ? "active" : ""}" data-act="draft" data-key="scope" data-value="${id}">${label}</button>`).join("");
  const counts = ["50", "100", "200", "custom", "all"].map(value => `<button type="button" class="chip ${draft.count === value ? "active" : ""}" data-act="draft" data-key="count" data-value="${value}">${value === "custom" ? "自定义" : value === "all" ? "全部" : value + "题"}</button>`).join("");
  const times = ["30", "60", "90", "120", "180", "custom", "0"].map(value => `<button type="button" class="chip ${draft.minutes === value ? "active" : ""}" data-act="draft" data-key="minutes" data-value="${value}">${value === "custom" ? "自定义" : value === "0" ? "不限时" : value + "分钟"}</button>`).join("");
  const wanted = draft.count === "all" ? usable : draft.count === "custom" ? Number(draft.countCustom) : Number(draft.count);
  const warn = Number.isInteger(wanted) && wanted > usable ? `<p class="result wrong">可判分题目只有 ${usable} 道，少于 ${wanted} 道。请改小题目数量。不会重复抽题凑数。</p>` : `<p class="muted">当前可抽 ${usable} 道。待核实题目不会进入试卷。</p>`;
  return `<div class="actions">${scopes}</div><h3>题量</h3><div class="actions">${counts}</div>${draft.count === "custom" ? `<label class="field">自定义题量<input id="count-custom" inputmode="numeric" value="${esc(draft.countCustom)}"></label>` : ""}<h3>时间</h3><div class="actions">${times}</div>${draft.minutes === "custom" ? `<label class="field">自定义分钟<input id="minutes-custom" inputmode="numeric" value="${esc(draft.minutesCustom)}"></label>` : ""}${kind === "exam" ? `<label class="check-line ${draft.computer ? "selected" : ""}"><input data-act="computer" type="checkbox" ${draft.computer ? "checked" : ""}> 机考模拟：宽屏显示题目区和答题卡，手机上答题卡可展开</label>` : ""}${warn}`;
}

function trainPage() {
  return shell(`<section class="card"><h2>模拟训练</h2><p>单选和判断点一下就能看对错和解析。多选选完后点查看答案。交卷后看整卷成绩。</p>${formFields("train")}<button class="primary" type="button" data-act="start-paper" data-kind="train">开始训练</button></section>`);
}

function examPage() {
  return shell(`<section class="card"><span class="badge warn">模拟练习</span><h2>模拟考试</h2><p>本页面仅为模拟练习，具体考试规则以当地鉴定站公告为准。这里不是官方考试系统。</p>${formFields("exam")}<button class="primary" type="button" data-act="start-paper" data-kind="exam">进入考试</button></section>
    <section class="note"><strong>计时规则</strong><p>限时考试按实际经过的时间计算。退出、切换页面、锁屏或重新打开后，到了截止时间就按未作答交卷。不限时没有倒计时，需要自己点交卷。做题过程中不显示答案和解析。</p>
    <strong>机考模拟参考了这些公开说明（查阅日期 2026-12-02）</strong>
    <ul>
      <li>优路教育 2026-07-03 对北京市消防救援总队消防行业职业技能鉴定站《2026年7月消防设施操作员职业技能鉴定公告》的转述：理论为计算机闭卷机考，在机房登录答题，题型通常有单项选择、多项选择和判断，时长一般 90 分钟，答完可以提交。<a href="https://www.youlu.com/xfy/article/CA20260703020000000003">来源</a></li>
      <li>优路教育 2026-04-03 整理的考场规则（文中称依据 2025 年 12 月征求意见稿）：登录后核对姓名、身份证号、准考证号和科目；不确定的题可以标记；检查后点交卷；电脑故障要举手，不要自己重启。<a href="https://www.youlu.com/xfy/content/CB202604020000001598">来源</a></li>
      <li>有考网 2026-09-13：时间结束系统自动交卷，结束前确认无误可以提前交卷。<a href="https://www.yongkao.com/gongcheng/xiaofangsheshi/149142.html">来源</a></li>
    </ul>
    <p>这些是培训网站对公告和考场规则的转述，不是鉴定站原文。本页只模仿常见的题目区、答题卡、标记、已答/未答、倒计时、上一题/下一题和交卷确认。</p></section>`);
}

function takePage() {
  const paper = state.paper;
  if (!paper || paper.submittedAt) return shell(`<section class="card"><p>没有进行中的试卷。</p><button class="primary" type="button" data-go="exam">去考试</button></section>`);
  const question = questionOf(paper.ids[paper.index]);
  const picked = paper.picks[question.id] || [];
  const remain = paper.deadline ? Math.max(0, paper.deadline - Date.now()) / 1000 : null;
  const answered = paper.ids.filter(id => (paper.picks[id] || []).length).length;
  const computer = paper.kind === "computer";
  const training = paper.kind === "train";
  if (training) paper.revealed ||= {};
  const revealed = training && !!paper.revealed?.[question.id];
  const status = revealed ? submissionStatus(question, picked) : "";
  const sheet = `<div class="card card-side ${cardOpen ? "open" : ""}"><h3>答题卡</h3><p class="muted">已答 ${answered} · 未答 ${paper.ids.length - answered}</p><div class="sheet">${paper.ids.map((id, index) => `<button type="button" data-act="paper-goto" data-index="${index}" class="${index === paper.index ? "current" : ""} ${(paper.picks[id] || []).length ? "done" : ""} ${paper.marked[id] ? "marked" : ""}">${index + 1}</button>`).join("")}</div></div>`;
  const marked = !!paper.marked[question.id];
  const multiConfirm = training && question.type === "multiple" && !revealed ? '<button class="primary" type="button" data-act="reveal-train">查看答案</button>' : "";
  const hint = training
    ? (question.type === "multiple" ? "多选选完后点查看答案。滑到别的题时，已选的答案也会先展开解析。" : "点一下选项，马上看对错和解析。")
    : "考试中不显示答案和解析。限时到点会自动交卷。";
  return shell(`<div class="exam-shell ${computer ? "computer" : ""}"><article class="question ${training ? "practice-card" : ""}"><div class="exam-top"><div class="meta"><span class="badge warn">模拟练习，不是官方考试</span><span>${paper.index + 1} / ${paper.ids.length}</span><span class="clock" id="clock">${remain == null ? "不限时" : "剩余 " + formatClock(remain)}</span></div><button class="icon-btn flag-btn ${marked ? "on" : ""}" type="button" data-act="mark" aria-pressed="${marked ? "true" : "false"}"><span aria-hidden="true">⚑</span>${marked ? "取消标记" : "标记"}</button></div><div class="progress-block"><div class="progress-label"><span>答题进度</span><strong>已答 ${answered} / ${paper.ids.length}</strong></div><div class="progress" role="progressbar" aria-valuenow="${answered}" aria-valuemin="0" aria-valuemax="${paper.ids.length}" aria-label="已答进度"><span style="width:${Math.round(answered / paper.ids.length * 100)}%"></span></div></div>${readSizeRow()}<h2 class="stem">${stemHtml(question.stem)}</h2><p class="muted">${esc(question.typeLabel)} · ${esc(question.source)} · ${question.id}</p><p class="muted">${hint}</p>${optionButtons(question, picked, revealed, revealed && question.scoreable ? "grade" : "")}<div class="actions">${multiConfirm}<button class="ghost" type="button" data-act="paper-step" data-dir="-1">上一题</button><button class="ghost" type="button" data-act="paper-step" data-dir="1">下一题</button><button class="ghost" type="button" data-act="toggle-card">答题卡</button><button class="danger" type="button" data-act="submit">交卷</button></div>${answerBox(question, status, picked, paper.praise?.[question.id])}</article>${sheet}</div>`);
}

function resultPage() {
  const paper = state.paper;
  if (!paper?.result) return shell(`<section class="card"><p>还没有刚交卷的成绩。历史在「做题记录」。</p></section>`);
  return shell(renderSummary(paper.result, paper.ids, paper.picks, `${paper.kind === "train" ? "模拟训练" : "模拟考试"}成绩`, paper.auto ? "时间到，已按规则自动交卷。" : "这是刚交卷的结果。"));
}

function renderSummary(summary, ids, picks, title, lead) {
  const filter = recordFilter;
  const rows = summary.rows.filter(row => filter === "all" || (filter === "right" && row.status === "right") || (filter === "wrong" && row.status === "wrong"));
  return `<section class="card"><span class="badge warn">模拟练习，不是官方成绩</span><h2>${esc(title)}</h2><p>${esc(lead || "")}</p><div class="cards"><div class="card"><b>${summary.score ?? "—"}</b><span>正确率（只算已判分）</span></div><div class="card"><b>${summary.correct}</b><span>正确</span></div><div class="card"><b>${summary.wrong}</b><span>错误</span></div><div class="card"><b>${summary.blank}</b><span>未作答</span></div></div><p class="muted">未作答 ${summary.blank} 道，待核实 ${summary.pending} 道。未作答不计入正确率，也会在下面标成「未作答」。</p><div class="actions">${[["all", "全部"], ["right", "只看答对"], ["wrong", "只看答错"]].map(([id, label]) => `<button type="button" class="chip ${filter === id ? "active" : ""}" data-act="record-filter" data-value="${id}">${label}</button>`).join("")}</div></section>${rows.map(row => detailBlock(questionOf(row.id), row.picked, row.status)).join("")}`;
}

function detailBlock(question, picked, status) {
  if (!question) return `<article class="question"><p>题目已不在当前题库。</p></article>`;
  const label = status === "blank" ? "未作答" : status === "right" ? "答对" : status === "wrong" ? "答错" : "待核实";
  const reveal = status === "right" || status === "wrong" ? "grade" : "";
  return `<article class="question"><div class="meta"><span class="badge">${label}</span><span class="badge">${esc(question.typeLabel)}</span><span class="badge">${esc(question.source)}</span></div><h2 class="stem">${stemHtml(question.stem)}</h2>${optionButtons(question, picked || [], true, reveal)}${status === "blank" ? "<div class=\"result pending\"><b>未作答</b></div>" : answerBox(question, status === "blank" ? "" : status, picked)}</article>`;
}

function planPage() {
  const plan = state.plan;
  const todayKey = dayKey();
  const today = state.stats.daily[todayKey] || { answers: 0, seconds: 0 };
  const start = Date.parse(plan.start + "T00:00:00+08:00");
  const todayMs = Date.parse(todayKey + "T00:00:00+08:00");
  const elapsed = Number.isFinite(start) ? Math.floor((todayMs - start) / 86400000) : 0;
  const left = elapsed < 0 ? plan.days : Math.max(0, plan.days - elapsed);
  const end = start + (plan.days - 1) * 86400000;
  const done = Object.entries(state.stats.daily).filter(([key]) => {
    const time = Date.parse(key + "T00:00:00+08:00");
    return time >= start && time <= Math.min(todayMs, end);
  }).reduce((sum, [, item]) => sum + (item.answers || 0), 0);
  return shell(`<section class="card"><h2>学习计划</h2><p>今天已答 ${today.answers} / ${plan.questions} 次，页面学习 ${Math.floor(today.seconds / 60)} / ${plan.minutes} 分钟。</p><p>开始 ${esc(plan.start)} ，共 ${plan.days} 天。${elapsed < 0 ? "计划还没开始。" : `含今天还剩 ${left} 天。`}</p><p>计划期内累计作答 ${done} 次。</p><p class="muted">iPhone 上的 Safari 不能保证每天提醒。本站没有服务器，也不能在锁屏后响铃。只有打开网页时，才能看到今天的进度。请不要把它当成已经生效的闹钟。</p></section>
    <section class="card"><form class="form" data-act="save-plan"><label class="field">每天计划题量<input name="questions" inputmode="numeric" value="${plan.questions}"></label><label class="field">每天学习分钟<input name="minutes" inputmode="numeric" value="${plan.minutes}"></label><label class="field">持续天数<input name="days" inputmode="numeric" value="${plan.days}"></label><label class="field">开始日期<input name="start" type="date" value="${esc(plan.start)}"></label><button class="primary" type="submit">保存计划</button></form></section>`);
}

function wrongEntries(removed) {
  const box = removed ? state.removed : state.wrong;
  return Object.entries(box).map(([id, entry]) => ({ id, entry, question: questionOf(entry.entryId) || questionOf(id) })).filter(item => item.question && (!wrongType || item.entry.type === wrongType));
}

function wrongPage() {
  const active = wrongEntries(false);
  const shown = wrongEntries(wrongView === "removed");
  const filters = [["", "全部"], ["single", "单选"], ["multiple", "多选"], ["judge", "判断"]].map(([id, label]) => `<button type="button" class="chip ${wrongType === id ? "active" : ""}" data-act="wrong-type" data-value="${id}">${label}</button>`).join("");
  return shell(`<section class="card"><h2>错题本</h2><p>当前 ${Object.keys(state.wrong).length} 道。押题里做错的题，按它的实际题型放进单选、多选或判断，并标明来自押题试卷。</p><div class="actions"><button type="button" class="chip ${wrongView === "active" ? "active" : ""}" data-act="wrong-view" data-value="active">当前错题</button><button type="button" class="chip ${wrongView === "removed" ? "active" : ""}" data-act="wrong-view" data-value="removed">已移出</button></div><div class="actions">${filters}</div><label class="field">移出规则<select data-act="rule">${["2", "3", "4", "5", "keep"].map(value => `<option value="${value}" ${state.wrongRule === value ? "selected" : ""}>${value === "keep" ? "一直保留，直到手动移出" : "连续答对 " + value + " 次移出"}</option>`).join("")}</select></label><p>${esc(ruleText(state.wrongRule))}</p><button class="primary" type="button" data-act="practice-wrong" ${shown.length && wrongView === "active" ? "" : "disabled"}>练习当前列表</button></section>
    <div class="list">${shown.map(({ id, entry, question }) => `<article class="question"><div class="meta"><span class="badge">${esc(question.typeLabel)}</span><span class="badge">${esc(question.source)}</span>${(entry.sources || []).includes("押题试卷") ? '<span class="badge warn">来自押题试卷</span>' : ""}</div><h2 class="stem">${stemHtml(question.stem)}</h2><p class="muted">连续答对 ${entry.streak || 0} 次</p><button class="ghost" type="button" data-act="wrong-edit" data-id="${esc(question.id)}" data-mode="${wrongView === "removed" ? "restore" : "remove"}">${wrongView === "removed" ? "恢复" : "移出"}</button></article>`).join("") || "<p class='note'>这里还没有题目。</p>"}</div>`);
}

function favoritePage() {
  const ids = Object.keys(state.favorites).filter(id => {
    const question = questionOf(id);
    if (!question) return false;
    if (favType && question.type !== favType) return false;
    if (favSource && question.source !== favSource) return false;
    return true;
  });
  const types = [["", "全部题型"], ["single", "单选"], ["multiple", "多选"], ["judge", "判断"]].map(([id, label]) => `<button type="button" class="chip ${favType === id ? "active" : ""}" data-act="fav-type" data-value="${id}">${label}</button>`).join("");
  const sources = ["", "单选题库", "多选题库", "判断题库", "押题试卷"].map(source => `<button type="button" class="chip ${favSource === source ? "active" : ""}" data-act="fav-source" data-value="${esc(source)}">${source || "全部来源"}</button>`).join("");
  return shell(`<section class="card"><h2>收藏夹</h2><p>收藏 ${Object.keys(state.favorites).length} 道，当前筛选 ${ids.length} 道。</p><div class="actions">${types}</div><div class="actions">${sources}</div><button class="primary" type="button" data-act="practice-fav" ${ids.length ? "" : "disabled"}>练习当前收藏</button></section><div class="list">${ids.map(id => { const question = questionOf(id); return `<button class="card" type="button" data-go="question/${encodeURIComponent(id)}"><span class="badge">${esc(question.typeLabel)}</span> <span class="badge">${esc(question.source)}</span><br>${esc(question.stem.slice(0, 70))}</button>`; }).join("")}</div>`);
}

function searchPage() {
  const hits = searchQuery ? searchQuestions(bank.questions, searchQuery).slice(0, 50) : [];
  return shell(`<section class="card"><h2>搜题</h2><label class="field">关键词<input id="search-box" value="${esc(searchQuery)}" placeholder="题干或选项"></label><button class="primary" type="button" data-act="search">搜索</button><p class="muted">${searchQuery ? `显示前 ${hits.length} 条` : "可搜索题干和选项。"}</p></section><div class="list">${hits.map(question => `<button class="card" type="button" data-go="question/${encodeURIComponent(question.id)}"><span class="badge">${esc(question.typeLabel)}</span> <span class="badge">${esc(question.source)}</span><br>${esc(question.stem.slice(0, 80))}</button>`).join("")}</div>`);
}

function questionPage() {
  const question = questionOf(focusId);
  if (!question) return shell(`<section class="card"><p>没有这道题。</p></section>`);
  const starred = !!state.favorites[question.id];
  return shell(`<article class="question"><div class="practice-top"><div class="meta"><span class="badge">${esc(question.typeLabel)}</span><span class="badge">${esc(question.source)}</span><span>${esc(question.id)}</span></div><button class="icon-btn fav ${starred ? "on" : ""}" type="button" data-act="fav" data-id="${esc(question.id)}" aria-pressed="${starred ? "true" : "false"}"><span aria-hidden="true">${starred ? "★" : "☆"}</span>${starred ? "已收藏" : "收藏"}</button></div><h2 class="stem">${stemHtml(question.stem)}</h2>${relationLine(question)}${optionButtons(question, question.scoreable ? question.answer : [], true, question.scoreable ? "key" : "")}<div class="actions"><button class="ghost" type="button" data-act="speak">朗读</button></div>${question.scoreable ? answerBox(question, "show", question.answer) : answerBox(question, "pending", [])}</article>`);
}

function statsPage() {
  const stats = state.stats;
  const graded = stats.graded;
  const rate = graded ? Math.round(stats.correct / graded * 100) : null;
  const days = [];
  for (let offset = 29; offset >= 0; offset -= 1) days.push(dayKey(Date.now() - offset * 86400000));
  const max = Math.max(1, ...days.map(day => stats.daily[day]?.answers || 0));
  const blocks = (list, title) => {
    const ids = new Set(list.filter(question => question.scoreable).map(question => question.canonical));
    const mastered = [...ids].filter(id => isMastered(stats.mastery[id])).length;
    return `<div class="card"><b>${mastered}</b><span>${title}</span><small>唯一题 ${ids.size} 道</small></div>`;
  };
  const typeTime = (key, label) => `<div class="card"><b>${Math.floor((stats.typeSeconds[key] || 0) / 60)}</b><span>${label}分钟</span></div>`;
  return shell(`<section class="card"><h2>学习统计</h2><div class="cards"><div class="card"><b>${stats.attempts}</b><span>累计作答次数</span></div><div class="card"><b>${rate ?? "—"}%</b><span>综合正确率</span></div><div class="card"><b>${Math.floor(stats.seconds / 60)}</b><span>学习分钟</span></div><div class="card"><b>${stats.trains}</b><span>模拟训练</span></div><div class="card"><b>${stats.exams}</b><span>模拟考试</span></div></div></section>
    <section class="note"><strong>统计规则</strong><p>同一道题每作答一次，累计次数加一。正确率只算已经确认并且判了分的作答，未作答和待核实不放进分母。掌握按题目的唯一编号计算：完全相同、或只差空白标点的押题，不在综合和押题里各算一遍。连续答对 2 次才算掌握，看过或只打开题目不算。答错后这道题的连续次数回到 0。</p><p>学习时长只在页面真正开着、并且没有切到后台时累计。锁屏、切走或浏览器放在后台的时间不加进去。题型时长和押题时长会交叉：押题里的单选会同时记到单选和押题上，这两个数不能直接相加。</p></section>
    <section class="card"><h3>近一个月每天作答</h3><div class="bars">${days.map(day => `<i title="${day} ${stats.daily[day]?.answers || 0}次" style="height:${Math.round((stats.daily[day]?.answers || 0) / max * 100)}%"></i>`).join("")}</div></section>
    <h3>各题库掌握</h3><div class="cards">${blocks(poolOf(bank.questions, "all"), "综合已掌握")}${blocks(poolOf(bank.questions, "single"), "单选已掌握")}${blocks(poolOf(bank.questions, "multiple"), "多选已掌握")}${blocks(poolOf(bank.questions, "judge"), "判断已掌握")}${blocks(poolOf(bank.questions, "predict"), "押题已掌握")}</div>
    <h3>分类学习分钟</h3><div class="cards">${typeTime("single", "单选")}${typeTime("multiple", "多选")}${typeTime("judge", "判断")}<div class="card"><b>${Math.floor((stats.sourceSeconds["押题试卷"] || 0) / 60)}</b><span>押题分钟</span></div></div>`);
}

function recordsPage() {
  const rows = state.records.map((record, index) => ({ record, index })).filter(({ record }) => recordKind === "all" || (recordKind === "daily" && record.kind === "daily") || (recordKind === "train" && record.kind === "train") || (recordKind === "exam" && (record.kind === "exam" || record.kind === "computer")));
  return shell(`<section class="card"><h2>做题记录</h2><div class="actions">${[["all", "全部"], ["daily", "日常练习"], ["train", "模拟训练"], ["exam", "模拟考试"]].map(([id, label]) => `<button type="button" class="chip ${recordKind === id ? "active" : ""}" data-act="record-kind" data-value="${id}">${label}</button>`).join("")}</div></section><div class="list">${rows.map(({ record, index }) => `<button class="card" type="button" data-go="record/${index}"><b>${esc(record.label || kindName(record.kind))}</b><span>${new Date(record.at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })} · 正确 ${record.correct || 0} · 错误 ${record.wrong || 0} · 未作答 ${record.blank || 0}</span></button>`).join("") || "<p class='note'>还没有记录。</p>"}</div>`);
}

function kindName(kind) {
  return { daily: "日常练习", train: "模拟训练", exam: "模拟考试", computer: "机考模拟" }[kind] || "练习";
}

function recordPage() {
  const record = state.records[recordCursor];
  if (!record) return shell(`<section class="card"><p>没有这条记录。</p></section>`);
  const summary = {
    rows: record.ids.map(id => ({ id, status: record.statuses[id] || "blank", picked: record.picks[id] || [] })),
    correct: record.correct || 0,
    wrong: record.wrong || 0,
    blank: record.blank || 0,
    pending: record.pending || 0,
    score: record.score
  };
  const original = bank.byId;
  if (record.questions) {
    const merged = new Map(original);
    Object.values(record.questions).forEach(question => { if (question?.id) merged.set(question.id, question); });
    bank.byId = merged;
  }
  try {
    return shell(`<p><button class="ghost" type="button" data-go="records">返回记录</button></p>` + renderSummary(summary, record.ids, record.picks, record.label || kindName(record.kind), "下面是当时保存的作答。"));
  } finally { bank.byId = original; }
}

function dataPage() {
  const unmapped = state.legacyUnmapped || [];
  return shell(`<section class="card"><h2>数据放在哪</h2><p>收藏、错题、计划和做题记录都写在这台浏览器的 localStorage，键名是 <code>${APP_KEY}</code>。没有账号，也不会自动同步到 iPhone、iPad 和电脑。换设备或清除网站数据前，请先导出，再到另一台设备导入。</p><div class="actions"><button class="primary" type="button" data-act="export">导出学习记录</button><button class="ghost" type="button" data-act="pick-import">导入学习记录</button><button class="ghost" type="button" data-act="export-legacy">下载更新前备份</button></div><p class="muted">第一次打开新版本时，会把旧键原样复制到 ${BACKUP_KEY}，不会清空 <code>zhixue-fire-wrong</code>、<code>fire-study-v2-progress</code> 和模拟页的旧记录。</p>${unmapped.length ? `<p>有 ${unmapped.length} 条旧错题没能安全对应到新题，仍留在备份里：${unmapped.map(item => esc(item.id)).join("、")}。</p>` : ""}</section>
    <section class="note"><strong>只用 iPhone 看网站、更新题库</strong><p>用 Safari 或平板浏览器打开 <a href="https://2010153875qq.github.io/zhixue-fire/">公开网址</a>，下拉可以刷新。浏览器可以提示「安装应用」或「添加到主屏幕」。这只是本机入口，学习记录仍然只在这台设备的这个浏览器里。</p><p>公开题库在仓库的 <code>data/bank.json</code>。要改公开内容：Safari 登录 GitHub，打开这个文件，改完提交到 main，等 GitHub Pages 部署后再刷新。手机上改大段 JSON 容易出错，改之前先导出学习记录。题目编号不要改，否则旧记录对不上。</p><p>也可以点下面的按钮，把 JSON 只导入这台手机练习。这样不会更新公开网站。</p><div class="actions"><button class="ghost" type="button" data-act="pick-bank">导入本机题库</button><button class="ghost" type="button" data-act="clear-bank">改回公开题库</button></div><p>中国大陆访问 github.io 可能不稳定。本站没有做国内 CDN，打不开时需要换网络后再试。</p><p>没有每天自动巡检。有核对过的新题时再更新文件；没有新题就不要改题干、答案或解析，也不要编造题目。可以自己设一个日历提醒，每月打开网站看题量是否仍是综合 649、押题 200。</p></section>
    <section class="note"><strong>断网时</strong><p>第一次需要网络把网页和题库下载到本机。之后断网，已缓存的练习、训练、考试、错题和记录仍可使用。检查新版本、刷新公开题库需要网络。朗读用的是手机自己的语音，不需要题库服务器。</p></section>
    <input id="import-file" type="file" accept="application/json,.json" hidden>
    <input id="bank-file" type="file" accept="application/json,.json" hidden>`);
}

function applyTone() {
  const kind = state?.paper?.kind;
  const formal = route === "exam" || ((route === "take" || route === "result") && kind && kind !== "train");
  document.body.dataset.tone = formal ? "formal" : "warm";
  app.dataset.route = route || "home";
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.content = formal ? "#eef1f6" : "#f6efe8";
}

function render() {
  parseRoute();
  applyTone();
  if (!bank) {
    app.innerHTML = `<section class="card"><h2>题库还没加载</h2><p>${esc(loadError || "正在读取 data/bank.json。")}</p><p class="muted">需要网络才能第一次下载。若已经打开过，断网时应能从缓存恢复。</p></section>`;
    return;
  }
  const pages = { home, practice: practicePage, train: trainPage, exam: examPage, take: takePage, result: resultPage, plan: planPage, wrong: wrongPage, fav: favoritePage, search: searchPage, stats: statsPage, records: recordsPage, record: recordPage, data: dataPage, more, question: questionPage };
  app.innerHTML = (pages[route] || home)();
  const clock = document.querySelector("#clock");
  if (clock && state.paper?.deadline && !state.paper.submittedAt) clock.textContent = "剩余 " + formatClock(Math.max(0, state.paper.deadline - Date.now()) / 1000);
  armSwipe();
}

const SWIPE_LOCK = 8;
const SWIPE_RATIO = 1.2;
const SWIPE_COMMIT = 34;
const SWIPE_EDGE = 28;
let gesture = null;

function reduceMotion() {
  return !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function swipeContext() {
  if (route === "practice" && state?.practice?.ids?.length) return { index: state.practice.index, last: state.practice.ids.length - 1 };
  if (route === "take" && state?.paper && !state.paper.submittedAt && state.paper.ids?.length) return { index: state.paper.index, last: state.paper.ids.length - 1 };
  return null;
}

function moveQuestion(dir) {
  const step = Number(dir);
  if (step !== 1 && step !== -1) return false;
  if (revealMultiInsteadOfLeaving()) return "stay";
  const ctx = swipeContext();
  if (!ctx) return false;
  const next = ctx.index + step;
  if (next < 0 || next > ctx.last) return false;
  if (route === "practice") state.practice.index = next;
  else state.paper.index = next;
  save();
  render();
  return true;
}

function questionCard() {
  return document.querySelector("article.question");
}

function slideIn(dir) {
  if (reduceMotion()) return;
  const card = questionCard();
  if (!card) return;
  card.animate(
    [
      { transform: `translateX(${dir > 0 ? 28 : -28}px)`, opacity: 0.72 },
      { transform: "translateX(0)", opacity: 1 }
    ],
    { duration: 220, easing: "ease-out" }
  );
}

function springBack(fromX) {
  if (!fromX || reduceMotion()) return;
  const card = questionCard();
  if (!card) return;
  card.animate(
    [{ transform: `translateX(${fromX}px)` }, { transform: "translateX(0)" }],
    { duration: 180, easing: "ease-out" }
  );
}

function clearPull() {
  if (!gesture?.card) return;
  gesture.card.classList.remove("is-swiping");
  gesture.card.style.transform = "";
}

function onSwipeStart(event) {
  gesture = null;
  if (event.touches.length !== 1 || !swipeContext()) return;
  const target = event.target;
  if (!(target instanceof Element) || target.closest("button, a, input, select, textarea, label")) return;
  const card = target.closest("article.question");
  if (!card) return;
  const touch = event.touches[0];
  if (touch.clientX < SWIPE_EDGE || touch.clientX > window.innerWidth - SWIPE_EDGE) return;
  gesture = { x: touch.clientX, y: touch.clientY, dx: 0, dy: 0, locked: "", pulled: 0, card };
}

function onSwipeMove(event) {
  if (!gesture) return;
  if (event.touches.length !== 1) {
    clearPull();
    gesture = null;
    return;
  }
  const touch = event.touches[0];
  gesture.dx = touch.clientX - gesture.x;
  gesture.dy = touch.clientY - gesture.y;
  const ax = Math.abs(gesture.dx);
  const ay = Math.abs(gesture.dy);
  if (!gesture.locked) {
    if (ax < SWIPE_LOCK && ay < SWIPE_LOCK) return;
    if (ay > ax * 1.15 && ay >= 12) gesture.locked = "v";
    else if (ax > ay * SWIPE_RATIO && ax >= 14) gesture.locked = "h";
    else if (Math.max(ax, ay) >= 28) gesture.locked = ax >= ay ? "h" : "v";
    else return;
  }
  if (gesture.locked !== "h") return;
  if (event.cancelable) event.preventDefault();
  const ctx = swipeContext();
  if (!ctx || reduceMotion()) return;
  const dir = gesture.dx < 0 ? 1 : -1;
  const edge = (dir > 0 && ctx.index >= ctx.last) || (dir < 0 && ctx.index <= 0);
  const limit = edge ? 16 : 42;
  const x = Math.max(-limit, Math.min(limit, gesture.dx * (edge ? 0.22 : 0.42)));
  gesture.card.classList.add("is-swiping");
  gesture.card.style.transform = `translateX(${x}px)`;
  gesture.pulled = x;
}

function finishSwipe() {
  if (!gesture) return;
  const { dx, dy, locked, pulled } = gesture;
  const horizontal = locked === "h" && Math.abs(dx) >= SWIPE_COMMIT && Math.abs(dx) > Math.abs(dy) * SWIPE_RATIO;
  clearPull();
  gesture = null;
  if (!horizontal) {
    springBack(pulled);
    return;
  }
  const dir = dx < 0 ? 1 : -1;
  const moved = moveQuestion(dir);
  if (moved === "stay") return;
  if (!moved) {
    springBack(dir > 0 ? -16 : 16);
    return;
  }
  slideIn(dir);
}

function cancelSwipe() {
  if (!gesture) return;
  const pulled = gesture.pulled;
  clearPull();
  gesture = null;
  springBack(pulled);
}

function armSwipe() {
  const card = swipeContext() ? questionCard() : null;
  if (!card) return;
  card.addEventListener("touchstart", onSwipeStart, { passive: true });
  card.addEventListener("touchmove", onSwipeMove, { passive: false });
  card.addEventListener("touchend", finishSwipe);
  card.addEventListener("touchcancel", cancelSwipe);
}

function startPractice(label = "日常练习") {
  if (state.practice && !confirm("换一套会离开当前练习。已做记录仍会保留。继续吗？")) return;
  const pool = poolOf(bank.questions, draft.scope);
  const ids = draft.order === "rand" ? shuffle(pool.map(question => question.id)) : pool.map(question => question.id);
  if (!ids.length) { toast("这个题库还没有题目"); return; }
  state.practice = { scope: draft.scope, order: draft.order, ids, index: 0, picks: {}, revealed: {}, label, recordId: "" };
  save();
  render();
}

function ensureDaily(question) {
  if (!state.practice.recordId) {
    state.practice.recordId = String(Date.now());
    state.records.unshift({
      id: state.practice.recordId, kind: "daily", label: state.practice.label || "日常练习",
      scope: state.practice.scope, at: Date.now(), ids: [], picks: {}, statuses: {}, questions: {},
      correct: 0, wrong: 0, blank: 0, pending: 0, score: null
    });
    state.records = state.records.slice(0, 30);
  }
  return state.records.find(record => record.id === state.practice.recordId);
}

function gradeCurrent() {
  const session = state.practice;
  const question = questionOf(session.ids[session.index]);
  const picked = session.picks[question.id] || [];
  if (!picked.length) { toast("请先选择答案"); return; }
  if (session.revealed[question.id]) return;
  session.revealed[question.id] = true;
  const status = submissionStatus(question, picked);
  recordAttempt(state, question, status);
  const record = ensureDaily(question);
  if (!record.ids.includes(question.id)) record.ids.push(question.id);
  record.picks[question.id] = picked;
  record.statuses[question.id] = status;
  record.questions[question.id] = question;
  const summary = scorePaper(bank.byId, { ids: record.ids, picks: record.picks });
  Object.assign(record, { correct: summary.correct, wrong: summary.wrong, blank: summary.blank, pending: summary.pending, score: summary.score });
  rememberPraise(session, question, status);
  save();
  render();
  scrollResultIntoView();
}

const PRAISE_RIGHT = [
  "润政太棒了",
  "做对了一道题",
  "润政，这题稳稳的",
  "漂亮，又拿下一题",
  "思路很清楚",
  "润政继续保持",
  "答得真好",
  "这题难不倒你"
];
const PRAISE_WRONG = [
  "再接再厉，不用气馁",
  "没关系，再接再厉，不用气馁",
  "这题先记下，不用气馁",
  "看完解析就好，再接再厉"
];
const praiseCursor = { right: 0, wrong: 0 };

function nextPraise(status) {
  const lines = status === "right" ? PRAISE_RIGHT : PRAISE_WRONG;
  const line = lines[praiseCursor[status] % lines.length];
  praiseCursor[status] += 1;
  return line;
}

function rememberPraise(box, question, status) {
  if (!box || !question || (status !== "right" && status !== "wrong")) return;
  box.praise ||= {};
  if (!box.praise[question.id]) box.praise[question.id] = nextPraise(status);
}

function scrollResultIntoView() {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  document.querySelector(".practice-card .result")?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
}

function revealTrain() {
  const paper = state.paper;
  const question = currentQuestion();
  if (!paper || paper.kind !== "train" || paper.submittedAt || !question) return;
  paper.revealed ||= {};
  const picked = paper.picks[question.id] || [];
  if (!picked.length) { toast("请先选择答案"); return; }
  if (paper.revealed[question.id]) return;
  paper.revealed[question.id] = true;
  rememberPraise(paper, question, submissionStatus(question, picked));
  save();
  render();
  scrollResultIntoView();
}

function revealMultiInsteadOfLeaving() {
  const question = currentQuestion();
  if (!question || question.type !== "multiple") return false;
  if (route === "practice" && state.practice && !state.practice.revealed[question.id] && (state.practice.picks[question.id] || []).length) {
    gradeCurrent();
    return true;
  }
  if (route === "take" && state.paper?.kind === "train" && !state.paper.submittedAt) {
    state.paper.revealed ||= {};
    if (!state.paper.revealed[question.id] && (state.paper.picks[question.id] || []).length) {
      revealTrain();
      return true;
    }
  }
  return false;
}

function readDraftInputs() {
  const count = document.querySelector("#count-custom");
  const minutes = document.querySelector("#minutes-custom");
  if (count) draft.countCustom = count.value.trim();
  if (minutes) draft.minutesCustom = minutes.value.trim();
}

function startPaper(kind) {
  readDraftInputs();
  const pool = poolOf(bank.questions, draft.scope);
  const count = draft.count === "custom" ? Number(draft.countCustom) : draft.count;
  const drawn = drawIds(pool, draft.count === "custom" ? Number(draft.countCustom) : count);
  if (!drawn.ok) { toast(drawn.message); return; }
  let minutes = 0;
  if (draft.minutes === "custom") {
    minutes = Number(draft.minutesCustom);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 300) { toast("自定义时间请填 1 到 300 的整数分钟"); return; }
  } else minutes = Number(draft.minutes);
  if (state.paper && !state.paper.submittedAt && !confirm("还有未交卷的练习。开始新的会替换它，原来的答案会丢失。继续吗？")) return;
  const now = Date.now();
  state.paper = {
    kind: kind === "exam" && draft.computer ? "computer" : kind,
    scope: draft.scope,
    ids: drawn.ids,
    index: 0,
    picks: {},
    marked: {},
    revealed: {},
    praise: {},
    startedAt: now,
    deadline: minutes ? now + minutes * 60000 : null,
    minutes,
    submittedAt: null,
    auto: false,
    result: null
  };
  cardOpen = false;
  save();
  go("take");
}

function finishPaper(reason) {
  const paper = state.paper;
  if (!paper || paper.submittedAt) return;
  const summary = scorePaper(bank.byId, paper);
  paper.submittedAt = Date.now();
  paper.auto = reason === "timeout";
  paper.result = summary;
  summary.rows.forEach(row => {
    if (row.status === "blank") return;
    recordAttempt(state, questionOf(row.id), row.status, paper.submittedAt);
  });
  if (paper.kind === "train") state.stats.trains += 1;
  else state.stats.exams += 1;
  const questions = {};
  paper.ids.forEach(id => { const question = questionOf(id); if (question) questions[id] = question; });
  state.records.unshift({
    id: String(paper.submittedAt),
    kind: paper.kind,
    label: paper.kind === "train" ? "模拟训练" : paper.kind === "computer" ? "机考模拟" : "模拟考试",
    scope: paper.scope,
    at: paper.submittedAt,
    ids: paper.ids,
    picks: paper.picks,
    statuses: Object.fromEntries(summary.rows.map(row => [row.id, row.status])),
    questions,
    correct: summary.correct,
    wrong: summary.wrong,
    blank: summary.blank,
    pending: summary.pending,
    score: summary.score,
    auto: paper.auto,
    wallSeconds: Math.round((paper.submittedAt - paper.startedAt) / 1000)
  });
  state.records = state.records.slice(0, 30);
  save();
  if (reason === "timeout") toast("时间到，已自动交卷");
  go("result");
}

function setPick(letter) {
  const session = route === "practice" ? state.practice : null;
  const paper = route === "take" ? state.paper : null;
  const question = currentQuestion();
  if (!question) return;
  if (session?.revealed[question.id] || paper?.revealed?.[question.id]) return;
  if (!session && !paper) return;
  const target = session ? session.picks : paper.picks;
  const current = new Set(target[question.id] || []);
  if (question.type === "multiple") current.has(letter) ? current.delete(letter) : current.add(letter);
  else { current.clear(); current.add(letter); }
  target[question.id] = [...current].sort();
  const instant = question.type !== "multiple" && (session || paper?.kind === "train");
  if (!instant) { save(); render(); return; }
  if (session) gradeCurrent();
  else revealTrain();
}

function speak(question = currentQuestion()) {
  if (!question) return;
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { toast("这台浏览器不能朗读"); return; }
  const text = question.stem.replace(/<br\s*\/?>/gi, "，") + "。" + question.options.map((item, index) => String.fromCharCode(65 + index) + "，" + item).join("。");
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "zh-CN";
  utterance.rate = 0.95;
  utterance.onerror = () => toast("朗读失败。请检查 iPhone 的静音开关、媒体音量和中文语音。");
  window.speechSynthesis.speak(utterance);
  toast("正在朗读。若没有声音，请检查静音开关和媒体音量。");
}

function download(name, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
}

function onClick(event) {
  const node = event.target.closest("[data-go],[data-act]");
  if (!node || !app.contains(node)) return;
  if (node.dataset.go) {
    if (node.dataset.scope) {
      draft.scope = node.dataset.scope;
      if (state.practice && state.practice.scope !== node.dataset.scope) state.practice = null;
      save();
    }
    if (node.dataset.computer != null) draft.computer = node.dataset.computer === "1";
    go(node.dataset.go);
    return;
  }
  const act = node.dataset.act;
  if (act === "text-size") { setTextSize(node.dataset.value); return; }
  if (act === "draft") { readDraftInputs(); draft[node.dataset.key] = node.dataset.value; render(); return; }
  if (act === "start-practice") { startPractice(); return; }
  if (act === "reset-practice") {
    if (state.practice && !confirm("离开这套练习？已经判过的题仍留在记录里。")) return;
    state.practice = null; save(); render(); return;
  }
  if (act === "pick") { setPick(node.dataset.letter); return; }
  if (act === "confirm") { gradeCurrent(); return; }
  if (act === "reveal-train") { revealTrain(); return; }
  if (act === "retry") {
    const question = currentQuestion();
    delete state.practice.revealed[question.id];
    delete state.practice.picks[question.id];
    if (state.practice.praise) delete state.practice.praise[question.id];
    save(); render(); return;
  }
  if (act === "step") { moveQuestion(Number(node.dataset.dir)); return; }
  if (act === "goto") { state.practice.index = Number(node.dataset.index); save(); render(); return; }
  if (act === "jump") {
    const value = Number(document.querySelector("#jump")?.value);
    if (!Number.isInteger(value)) return;
    state.practice.index = Math.max(0, Math.min(state.practice.ids.length - 1, value - 1));
    save(); render(); return;
  }
  if (act === "fav") {
    const id = node.dataset.id || currentQuestion()?.id;
    if (!id) return;
    if (state.favorites[id]) delete state.favorites[id];
    else state.favorites[id] = Date.now();
    save(); render(); return;
  }
  if (act === "speak") { speak(); return; }
  if (act === "start-paper") { startPaper(node.dataset.kind); return; }
  if (act === "paper-step") { moveQuestion(Number(node.dataset.dir)); return; }
  if (act === "paper-goto") { state.paper.index = Number(node.dataset.index); cardOpen = false; save(); render(); return; }
  if (act === "mark") {
    const id = currentQuestion().id;
    state.paper.marked[id] = !state.paper.marked[id];
    save(); render(); return;
  }
  if (act === "toggle-card") { cardOpen = !cardOpen; render(); return; }
  if (act === "submit") {
    const blanks = state.paper.ids.filter(id => !(state.paper.picks[id] || []).length).length;
    if (confirm(`还有 ${blanks} 道题未作答。确定交卷吗？交卷后才能看答案和解析。`)) finishPaper("manual");
    return;
  }
  if (act === "record-filter") { recordFilter = node.dataset.value; render(); return; }
  if (act === "record-kind") { recordKind = node.dataset.value; render(); return; }
  if (act === "wrong-view") { wrongView = node.dataset.value; render(); return; }
  if (act === "wrong-type") { wrongType = node.dataset.value; render(); return; }
  if (act === "wrong-edit") {
    const question = questionOf(node.dataset.id);
    manualWrong(state, question, node.dataset.mode);
    save(); render(); return;
  }
  if (act === "practice-wrong") {
    const ids = wrongEntries(false).map(item => item.question.id);
    state.practice = { scope: "wrong", order: "seq", ids, index: 0, picks: {}, revealed: {}, label: "错题练习", recordId: "" };
    save(); go("practice"); return;
  }
  if (act === "fav-type") { favType = node.dataset.value; render(); return; }
  if (act === "fav-source") { favSource = node.dataset.value; render(); return; }
  if (act === "practice-fav") {
    const ids = Object.keys(state.favorites).filter(id => questionOf(id));
    state.practice = { scope: "fav", order: "seq", ids, index: 0, picks: {}, revealed: {}, label: "收藏练习", recordId: "" };
    save(); go("practice"); return;
  }
  if (act === "search") { searchQuery = document.querySelector("#search-box")?.value.trim() || ""; render(); return; }
  if (act === "reload") { location.reload(); return; }
  if (act === "export") download("智学消防-学习记录.json", { format: "zhixue-fire-backup-v1", exportedAt: new Date().toISOString(), state });
  if (act === "export-legacy") download("智学消防-更新前备份.json", readJson(BACKUP_KEY) || { empty: true });
  if (act === "pick-import") document.querySelector("#import-file").click();
  if (act === "pick-bank") document.querySelector("#bank-file").click();
  if (act === "clear-bank") { localStorage.removeItem("zhixue-fire-bank-local"); location.reload(); }
}

function onChange(event) {
  if (event.target.dataset.act === "rule") {
    state.wrongRule = normalizeRule(event.target.value);
    save(); render();
  }
  if (event.target.dataset.act === "computer") draft.computer = event.target.checked;
  if (event.target.id === "count-custom") draft.countCustom = event.target.value.trim();
  if (event.target.id === "minutes-custom") draft.minutesCustom = event.target.value.trim();
}

function onSubmit(event) {
  const form = event.target.closest("form");
  if (!form || form.dataset.act !== "save-plan") return;
  event.preventDefault();
  const data = new FormData(form);
  const questions = Number(data.get("questions"));
  const minutes = Number(data.get("minutes"));
  const days = Number(data.get("days"));
  const start = String(data.get("start") || "");
  if (![questions, minutes, days].every(value => Number.isInteger(value) && value > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(start)) {
    toast("请填写大于 0 的整数，并选择开始日期");
    return;
  }
  state.plan = { questions, minutes, days, start };
  save();
  toast("学习计划已保存在本机");
  render();
}

async function onFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (event.target.id === "import-file") {
      if (data.format !== "zhixue-fire-backup-v1" || !data.state?.stats || !Array.isArray(data.state.records)) throw Error("不是本站导出的学习记录");
      if (!confirm("导入会替换这台浏览器里的当前学习记录。原来的旧键不会删除。继续吗？")) return;
      state = data.state;
      save();
      toast("学习记录已导入");
      render();
      return;
    }
    if (!Array.isArray(data.questions) || !data.questions.length) throw Error("题库里没有 questions");
    const ids = new Set();
    data.questions.forEach(question => {
      if (!question.id || ids.has(question.id) || !question.stem || !Array.isArray(question.options)) throw Error("题目格式不完整");
      ids.add(question.id);
    });
    localStorage.setItem("zhixue-fire-bank-local", JSON.stringify(data));
    location.reload();
  } catch (error) {
    toast("没能导入：" + error.message);
  }
}

function tick() {
  const now = Date.now();
  const hidden = document.hidden;
  const delta = (now - lastTick) / 1000;
  lastTick = now;
  if (!hidden && state && bank) {
    addVisibleSeconds(state, currentQuestion(), delta);
    saveClock += delta;
    if (saveClock >= 4) { save(); saveClock = 0; }
  }
  if (state?.paper && paperExpired(state.paper, now)) finishPaper("timeout");
  const clock = document.querySelector("#clock");
  if (clock && state?.paper && !state.paper.submittedAt) {
    clock.textContent = state.paper.deadline ? "剩余 " + formatClock(Math.max(0, state.paper.deadline - now) / 1000) : "不限时";
  }
}

async function checkVersion() {
  try {
    const response = await fetch("./index.html", { cache: "no-store" });
    if (!response.ok) return;
    const text = await response.text();
    const match = text.match(/name="fire-release" content="([^"]+)"/);
    if (match && match[1] !== RELEASE) { latest = true; render(); }
  } catch (error) { /* 离线时不提示新版本 */ }
}

async function boot() {
  backupLegacy();
  try {
    const response = await fetch("./data/bank.json", { cache: "no-cache" });
    if (!response.ok) throw Error("题库文件没有返回");
    bank = indexBank(await response.json());
  } catch (error) {
    loadError = "题库加载失败。请检查网络后刷新。如果之前打开过，浏览器缓存也可能暂时不可用。";
  }
  const local = readJson("zhixue-fire-bank-local");
  if (local?.questions?.length) { bank = indexBank(local); usingLocalBank = true; loadError = ""; }
  const saved = readJson(APP_KEY);
  if (saved?.version === 1 && saved.stats && Array.isArray(saved.records)) state = saved;
  else {
    const raw = {};
    for (const key of LEGACY_KEYS) raw[key] = readJson(key);
    state = bank ? migrateLegacy(raw, bank.questions, bank.meta?.legacyMap || {}) : emptyState();
    if (bank) save();
  }
  state.wrongRule = normalizeRule(state.wrongRule);
  state.favorites ||= {};
  state.wrong ||= {};
  state.removed ||= {};
  state.records ||= [];
  state.stats ||= emptyState().stats;
  if (bank && state.paper && paperExpired(state.paper)) finishPaper("timeout");
  loadTextSize();
  app.addEventListener("click", onClick);
  app.addEventListener("change", onChange);
  app.addEventListener("submit", onSubmit);
  document.addEventListener("change", event => { if (event.target?.id === "import-file" || event.target?.id === "bank-file") onFile(event); });
  window.addEventListener("hashchange", render);
  document.addEventListener("visibilitychange", () => {
    lastTick = Date.now();
    if (document.hidden) save();
    else if (state?.paper && paperExpired(state.paper)) finishPaper("timeout");
  });
  window.addEventListener("pagehide", save);
  setInterval(tick, 1000);
  render();
  checkVersion();
  setInterval(checkVersion, 10 * 60 * 1000);
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

boot();
