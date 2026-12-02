/* 纯函数：判分、错题、抽题、迁移。不读写浏览器存储。 */
export const APP_KEY = "zhixue-fire-app-v1";
export const BACKUP_KEY = "zhixue-fire-legacy-backup";
export const RULES = ["2", "3", "4", "5", "keep"];
export const LEGACY_KEYS = [
  "zhixue-fire-wrong",
  "fire-study-v2-progress",
  "fire-study-v2-imported",
  "fire-exam-wrong-v1",
  "fire-exam-wrong-progress-v1",
  "fire-exam-wrong-rule-v1",
  "fire-exam-session-v1",
  "fire-exam-history-v1",
  "fire-exam-analysis-visibility-v1",
  "fire-exam-study-center-v1"
];
export const SCOPES = [
  ["all", "综合题库"],
  ["single", "单选题库"],
  ["multiple", "多选题库"],
  ["judge", "判断题库"],
  ["predict", "押题试卷"]
];

export function dayKey(time = Date.now()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(time));
}

export function emptyState(now = Date.now()) {
  return {
    version: 1,
    plan: { questions: 30, minutes: 40, days: 30, start: dayKey(now) },
    wrongRule: "2",
    favorites: {},
    wrong: {},
    removed: {},
    practice: null,
    paper: null,
    records: [],
    stats: {
      attempts: 0,
      graded: 0,
      correct: 0,
      ungraded: 0,
      seconds: 0,
      typeSeconds: { single: 0, multiple: 0, judge: 0 },
      sourceSeconds: { "单选题库": 0, "多选题库": 0, "判断题库": 0, "押题试卷": 0 },
      daily: {},
      mastery: {},
      trains: 0,
      exams: 0
    },
    legacyUnmapped: [],
    migrated: false
  };
}

export function poolOf(questions, scope) {
  if (scope === "predict") return questions.filter(q => q.source === "押题试卷");
  if (scope === "single") return questions.filter(q => q.source === "单选题库");
  if (scope === "multiple") return questions.filter(q => q.source === "多选题库");
  if (scope === "judge") return questions.filter(q => q.source === "判断题库");
  return questions.filter(q => q.source !== "押题试卷");
}

export function grade(question, picked) {
  if (!question || !question.scoreable) return { graded: false, correct: null };
  const need = [...(question.answer || [])].map(letter => String(letter).toUpperCase()).sort();
  const got = [...(picked || [])].map(letter => String(letter).toUpperCase()).filter(Boolean).sort();
  if (!got.length) return { graded: false, correct: null, blank: true };
  const correct = need.length === got.length && need.every((letter, index) => letter === got[index]);
  return { graded: true, correct, blank: false };
}

export function submissionStatus(question, picked) {
  const result = grade(question, picked);
  if (result.blank) return "blank";
  if (!result.graded) return "pending";
  return result.correct ? "right" : "wrong";
}

export function normalizeRule(value) {
  const text = value && typeof value === "object" ? value.value : value;
  return RULES.includes(String(text)) ? String(text) : "2";
}

export function updateWrong(state, question, status, now = Date.now()) {
  if (!question || (status !== "right" && status !== "wrong")) return { removed: false };
  const id = question.canonical || question.id;
  const current = state.wrong[id];
  const sources = new Set(current?.sources || []);
  sources.add(question.source);
  if (status === "wrong") {
    delete state.removed[id];
    state.wrong[id] = {
      streak: 0,
      type: question.type,
      sources: [...sources],
      entryId: question.id,
      at: now
    };
    return { removed: false };
  }
  if (!current) return { removed: false };
  const streak = (current.streak || 0) + 1;
  const limit = state.wrongRule === "keep" ? Infinity : Number(state.wrongRule);
  if (streak >= limit) {
    state.removed[id] = {
      ...current,
      streak,
      sources: [...sources],
      entryId: question.id,
      reason: "auto",
      at: now
    };
    delete state.wrong[id];
    return { removed: true };
  }
  state.wrong[id] = { ...current, streak, sources: [...sources], entryId: question.id, at: now };
  return { removed: false };
}

export function manualWrong(state, question, action, now = Date.now()) {
  const id = question.canonical || question.id;
  if (action === "remove" && state.wrong[id]) {
    state.removed[id] = { ...state.wrong[id], reason: "manual", at: now };
    delete state.wrong[id];
  } else if (action === "restore" && state.removed[id]) {
    const restored = { ...state.removed[id] };
    delete restored.reason;
    restored.streak = 0;
    restored.at = now;
    state.wrong[id] = restored;
    delete state.removed[id];
  }
}

export function updateMastery(state, question, correct) {
  if (!question || correct == null) return;
  const id = question.canonical || question.id;
  state.stats.mastery[id] = correct ? (state.stats.mastery[id] || 0) + 1 : 0;
}

export function isMastered(count) {
  return Number(count) >= 2;
}

export function recordAttempt(state, question, status, now = Date.now()) {
  const stats = state.stats;
  stats.attempts += 1;
  const today = stats.daily[dayKey(now)] || (stats.daily[dayKey(now)] = { answers: 0, correct: 0, seconds: 0 });
  today.answers += 1;
  if (status === "pending" || status === "blank") {
    if (status === "pending") stats.ungraded += 1;
    return;
  }
  stats.graded += 1;
  if (status === "right") {
    stats.correct += 1;
    today.correct += 1;
  }
  updateMastery(state, question, status === "right");
  updateWrong(state, question, status, now);
}

export function addVisibleSeconds(state, question, seconds) {
  const amount = Math.max(0, Math.min(5, Number(seconds) || 0));
  if (!amount) return 0;
  state.stats.seconds += amount;
  const today = state.stats.daily[dayKey()] || (state.stats.daily[dayKey()] = { answers: 0, correct: 0, seconds: 0 });
  today.seconds += amount;
  if (question) {
    if (state.stats.typeSeconds[question.type] != null) state.stats.typeSeconds[question.type] += amount;
    if (state.stats.sourceSeconds[question.source] != null) state.stats.sourceSeconds[question.source] += amount;
  }
  return amount;
}

export function shuffle(list, random = Math.random) {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

export function drawIds(questions, count, random = Math.random) {
  const usable = questions.filter(question => question.scoreable);
  const wanted = count === "all" ? usable.length : Number(count);
  if (!Number.isInteger(wanted) || wanted < 1) {
    return { ok: false, available: usable.length, message: "请填写大于 0 的整数题量。" };
  }
  if (wanted > usable.length) {
    return {
      ok: false,
      available: usable.length,
      message: `当前可自动判分的题目有 ${usable.length} 道，少于 ${wanted} 道。请把题量改到 ${usable.length} 以内，或更换题库。不会用重复题凑数。`
    };
  }
  return { ok: true, available: usable.length, ids: shuffle(usable.map(question => question.id), random).slice(0, wanted) };
}

export function searchQuestions(questions, query) {
  const text = String(query || "").trim().toLowerCase();
  if (!text) return [];
  return questions.filter(question => `${question.stem}\n${question.options.join("\n")}`.toLowerCase().includes(text));
}

export function paperExpired(paper, now = Date.now()) {
  return !!(paper && !paper.submittedAt && paper.deadline && now >= paper.deadline);
}

export function scorePaper(byId, paper) {
  let correct = 0;
  let wrong = 0;
  let blank = 0;
  let pending = 0;
  const rows = paper.ids.map(id => {
    const question = byId.get(id);
    const picked = paper.picks[id] || [];
    const status = question ? submissionStatus(question, picked) : "pending";
    if (status === "right") correct += 1;
    else if (status === "wrong") wrong += 1;
    else if (status === "blank") blank += 1;
    else pending += 1;
    return { id, status, picked };
  });
  const graded = correct + wrong;
  return {
    rows,
    correct,
    wrong,
    blank,
    pending,
    graded,
    score: graded ? Math.round(correct / graded * 100) : null
  };
}

function rememberId(map, id, questionsById, legacyMap) {
  if (questionsById.has(id)) return questionsById.get(id);
  const mapped = legacyMap[id];
  if (mapped && questionsById.has(mapped)) return questionsById.get(mapped);
  return null;
}

export function migrateLegacy(raw, questions, legacyMap) {
  const state = emptyState();
  const byId = new Map(questions.map(question => [question.id, question]));
  const unmapped = [];
  const take = (id, sourceName) => {
    const question = rememberId(byId, id, byId, legacyMap);
    if (!question) {
      if (id) unmapped.push({ id, sourceName });
      return;
    }
    const key = question.canonical || question.id;
    const sources = new Set(state.wrong[key]?.sources || []);
    sources.add(question.source);
    if (sourceName === "押题试卷" || question.source === "押题试卷") sources.add("押题试卷");
    state.wrong[key] = state.wrong[key] || {
      streak: 0,
      type: question.type,
      sources: [],
      entryId: question.id,
      at: 0
    };
    state.wrong[key].sources = [...sources];
    state.wrong[key].entryId = question.id;
  };

  const rootWrong = Array.isArray(raw["zhixue-fire-wrong"]) ? raw["zhixue-fire-wrong"] : [];
  rootWrong.forEach(id => { if (typeof id === "string") take(id, "首页旧错题"); });

  const study = raw["fire-study-v2-progress"];
  if (study && study.wrong && typeof study.wrong === "object" && !Array.isArray(study.wrong)) {
    Object.keys(study.wrong).forEach(id => take(id, "学习页旧错题"));
  }
  const examWrong = raw["fire-exam-wrong-v1"];
  if (examWrong && typeof examWrong === "object" && !Array.isArray(examWrong)) {
    Object.keys(examWrong).forEach(id => { if (examWrong[id]) take(id, "模拟页旧错题"); });
  }
  const progress = raw["fire-exam-wrong-progress-v1"];
  if (progress && typeof progress === "object") {
    Object.entries(progress).forEach(([id, count]) => {
      const question = rememberId(byId, id, byId, legacyMap);
      if (!question || !Number.isFinite(count)) return;
      const key = question.canonical || question.id;
      if (state.wrong[key]) state.wrong[key].streak = Math.max(0, Math.floor(count));
    });
  }
  const center = raw["fire-exam-study-center-v1"];
  if (center && center.stats && typeof center.stats === "object") {
    const stats = center.stats;
    if (Number.isFinite(stats.total)) state.stats.attempts += stats.total;
    if (Number.isFinite(stats.correct)) state.stats.correct += stats.correct;
    if (Number.isFinite(stats.seconds)) state.stats.seconds += stats.seconds;
    if (Number.isFinite(stats.exams)) state.stats.exams += stats.exams;
    if (Number.isFinite(stats.practices)) state.stats.trains += stats.practices;
    state.stats.graded = Math.max(state.stats.graded, state.stats.correct);
    if (stats.masteryCanonical && typeof stats.masteryCanonical === "object") {
      Object.entries(stats.masteryCanonical).forEach(([id, count]) => {
        const question = rememberId(byId, id, byId, legacyMap);
        if (!question || !Number.isFinite(count)) return;
        const key = question.canonical || question.id;
        state.stats.mastery[key] = Math.max(state.stats.mastery[key] || 0, Math.floor(count));
      });
    }
    if (center.favorites && typeof center.favorites === "object") {
      Object.keys(center.favorites).forEach(id => {
        const question = rememberId(byId, id, byId, legacyMap);
        if (question) state.favorites[question.id] = center.favorites[id] || 1;
      });
    }
    if (center.plan && typeof center.plan === "object") {
      state.plan = {
        questions: positive(center.plan.questions, 30),
        minutes: positive(center.plan.minutes, 40),
        days: positive(center.plan.days, 30),
        start: /^\d{4}-\d{2}-\d{2}$/.test(center.plan.start) ? center.plan.start : state.plan.start
      };
    }
  }
  state.wrongRule = normalizeRule(raw["fire-exam-wrong-rule-v1"]);
  if (center && center.wrongRule) state.wrongRule = normalizeRule(center.wrongRule);
  state.legacyUnmapped = unmapped;
  state.migrated = true;
  return state;
}

function positive(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

export function ruleText(rule) {
  return rule === "keep"
    ? "错题会一直留在错题本里，直到你手动移出。答对不会自动移出。"
    : `错题从进入错题本后连续答对 ${rule} 次就自动移出。中途再做错，连续次数回到 0。只统计已判分的作答。`;
}

export function formatClock(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const rest = seconds % 60;
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}
