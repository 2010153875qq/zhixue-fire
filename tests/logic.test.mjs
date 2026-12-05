import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addVisibleSeconds, drawIds, emptyState, grade, isMastered, manualWrong,
  migrateLegacy, paperExpired, poolOf, recordAttempt, scorePaper, searchQuestions,
  submissionStatus, updateWrong
} from "../assets/logic.js";

const bank = JSON.parse(readFileSync(new URL("../data/bank.json", import.meta.url)));
const questions = bank.questions;
const byId = new Map(questions.map(question => [question.id, question]));
const single = byId.get("single-1");
const multi = questions.find(question => question.type === "multiple" && question.scoreable);
const judge = questions.find(question => question.type === "judge" && question.scoreable);
const predict = questions.find(question => question.source === "押题试卷");

test("imported counts stay exact", () => {
  assert.equal(bank.meta.counts.single, 320);
  assert.equal(bank.meta.counts.multiple, 114);
  assert.equal(bank.meta.counts.judge, 215);
  assert.equal(bank.meta.counts.comprehensive, 649);
  assert.equal(bank.meta.counts.predict, 200);
  assert.equal(bank.meta.counts.exactRaw, 77);
  assert.equal(bank.meta.counts.stemIdenticalOptionDiff, 13);
  assert.equal(bank.meta.counts.predictOnlyStrict, 110);
  assert.equal(bank.meta.counts.pending, 0);
  assert.equal(bank.meta.counts.noExplanation, 11);
  assert.equal(questions.filter(question => question.scoreable).length, 849);
  assert.equal(new Set(questions.map(question => question.id)).size, 849);
});

test("grades single, multiple and judge without partial credit", () => {
  assert.equal(submissionStatus(single, [single.answer[0]]), "right");
  assert.equal(submissionStatus(single, ["A"] ), single.answer[0] === "A" ? "right" : "wrong");
  assert.equal(submissionStatus(single, []), "blank");
  assert.equal(submissionStatus(multi, multi.answer), "right");
  assert.equal(submissionStatus(multi, [multi.answer[0]]), "wrong");
  assert.equal(submissionStatus(judge, judge.answer), "right");
  assert.equal(submissionStatus(judge, judge.answer[0] === "A" ? ["B"] : ["A"]), "wrong");
  const pending = { ...single, scoreable: false };
  assert.equal(submissionStatus(pending, ["A"]), "pending");
  assert.equal(grade(pending, ["A"]).graded, false);
});

test("wrong streak resets and removes only after the chosen run", () => {
  const state = emptyState();
  state.wrongRule = "2";
  updateWrong(state, single, "wrong");
  assert.equal(state.wrong[single.canonical].streak, 0);
  updateWrong(state, single, "right");
  assert.equal(state.wrong[single.canonical].streak, 1);
  updateWrong(state, single, "wrong");
  assert.equal(state.wrong[single.canonical].streak, 0);
  updateWrong(state, single, "right");
  updateWrong(state, single, "right");
  assert.equal(state.wrong[single.canonical], undefined);
  assert.equal(state.removed[single.canonical].reason, "auto");
  state.wrongRule = "keep";
  updateWrong(state, multi, "wrong");
  updateWrong(state, multi, "right");
  updateWrong(state, multi, "right");
  assert.ok(state.wrong[multi.canonical]);
  manualWrong(state, multi, "remove");
  assert.equal(state.removed[multi.canonical].reason, "manual");
  manualWrong(state, multi, "restore");
  assert.equal(state.wrong[multi.canonical].streak, 0);
});

test("predict mistakes keep their real type and source", () => {
  const state = emptyState();
  updateWrong(state, predict, "wrong");
  const entry = state.wrong[predict.canonical];
  assert.equal(entry.type, predict.type);
  assert.ok(entry.sources.includes("押题试卷"));
});

test("draw refuses short banks and never repeats", () => {
  const few = poolOf(questions, "multiple");
  const blocked = drawIds(few, 200, () => 0.1);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.available, 114);
  const drawn = drawIds(few, 10, () => 0.3);
  assert.equal(new Set(drawn.ids).size, 10);
  const all = drawIds(poolOf(questions, "all"), "all");
  assert.equal(all.ids.length, 649);
});

test("mastery ignores blanks and uses one id for exact copies", () => {
  const state = emptyState();
  const copy = questions.find(question => question.relation === "exact");
  assert.ok(copy);
  assert.notEqual(copy.canonical, copy.id);
  recordAttempt(state, copy, "blank");
  assert.equal(state.stats.mastery[copy.canonical], undefined);
  recordAttempt(state, copy, "right");
  recordAttempt(state, byId.get(copy.canonical), "right");
  assert.equal(state.stats.mastery[copy.canonical], 2);
  assert.equal(isMastered(state.stats.mastery[copy.canonical]), true);
  assert.equal(state.stats.attempts, 3);
  assert.equal(state.stats.graded, 2);
});

test("search, expiry and visible time", () => {
  const found = searchQuestions(questions, single.options[0].slice(0, 4));
  assert.ok(found.some(question => question.id === single.id));
  assert.equal(paperExpired({ deadline: 100, submittedAt: null }, 100), true);
  assert.equal(paperExpired({ deadline: 100, submittedAt: 90 }, 200), false);
  assert.equal(paperExpired({ deadline: null, submittedAt: null }, 999), false);
  const state = emptyState();
  addVisibleSeconds(state, predict, 2);
  assert.equal(state.stats.seconds, 2);
  assert.equal(state.stats.typeSeconds[predict.type], 2);
  assert.equal(state.stats.sourceSeconds["押题试卷"], 2);
  addVisibleSeconds(state, single, 30);
  assert.equal(state.stats.seconds, 7);
});

test("legacy wrong ids move onto the new question and unmatched ids stay listed", () => {
  const state = migrateLegacy({
    "zhixue-fire-wrong": ["XA-S-001", "XA-S-036"],
    "fire-exam-wrong-v1": { "single-2": true },
    "fire-exam-wrong-rule-v1": { value: "4" },
    "fire-exam-study-center-v1": { version: 1, stats: { total: 3, correct: 2, seconds: 15, exams: 1, practices: 1, masteryCanonical: {} }, favorites: { "judge-1": 1 }, plan: { questions: 10, minutes: 20, days: 5, start: "2026-01-01" }, records: [] }
  }, questions, bank.meta.legacyMap);
  assert.ok(state.wrong[byId.get("single-1").canonical]);
  assert.ok(state.wrong["single-2"]);
  assert.equal(state.legacyUnmapped.some(item => item.id === "XA-S-036"), true);
  assert.equal(state.wrongRule, "4");
  assert.equal(state.favorites["judge-1"], 1);
  assert.equal(state.plan.questions, 10);
  assert.equal(state.stats.exams, 1);
});

test("site release markers stay in sync", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const app = readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  const meta = html.match(/name="fire-release" content="([^"]+)"/);
  assert.ok(meta);
  assert.match(sw, new RegExp(`const CACHE = "zhixue-fire-${meta[1]}"`));
  assert.match(app, new RegExp(`const RELEASE = "${meta[1]}"`));
  assert.equal(meta[1], "20261205-3");
});

test("paper score marks blanks separately", () => {
  const paper = { ids: [single.id, multi.id], picks: { [single.id]: single.answer } };
  const scored = scorePaper(byId, paper);
  assert.equal(scored.correct, 1);
  assert.equal(scored.blank, 1);
  assert.equal(scored.rows[1].status, "blank");
});
