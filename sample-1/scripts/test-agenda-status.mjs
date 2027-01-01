// Unit tests for lib/agenda-status.ts (no test framework in this repo: uses node:test).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(here, "../lib/agenda-status.ts"), "utf8");
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agenda-status-")), "agenda-status.mjs");
fs.writeFileSync(tmp, js);
const { AgendaStatus, calculateAgendaStatus, isAwaitingFirstVote } = await import(pathToFileURL(tmp).href);

const B = (n) => BigInt(n);
const Q = B(2);
const base = {
  status: AgendaStatus.NOTICE,
  noticeEndTimestamp: B(1000),
  votingStartedTimestamp: B(0),
  votingEndTimestamp: B(0),
  executableLimitTimestamp: B(0),
  executedTimestamp: B(0),
  executed: false,
  countingYes: B(0),
  countingNo: B(0),
  countingAbstain: B(0),
};
const voting = { ...base, status: AgendaStatus.VOTING, votingStartedTimestamp: B(2000), votingEndTimestamp: B(3000), executableLimitTimestamp: B(4000) };

test("notice period not over -> NOTICE", () => {
  assert.equal(calculateAgendaStatus(base, Q, B(999)), AgendaStatus.NOTICE);
  assert.equal(isAwaitingFirstVote(base, B(999)), false);
});

test("notice over, no vote yet -> votable, voting not started", () => {
  // DAOAgendaManager.isVotableStatus: status == NOTICE && noticeEndTimestamp <= now
  for (const now of [B(1000), B(1001), B(10_000_000)]) {
    assert.equal(calculateAgendaStatus(base, Q, now), AgendaStatus.VOTING);
    assert.equal(isAwaitingFirstVote(base, now), true);
  }
});

test("status unknown (legacy data) falls back to timestamps", () => {
  const { status, ...noStatus } = base;
  assert.equal(isAwaitingFirstVote(noStatus, B(2000)), true);
});

test("ended by owner without voting -> ENDED, not votable", () => {
  const a = { ...base, status: AgendaStatus.ENDED };
  assert.equal(isAwaitingFirstVote(a, B(2000)), false);
  assert.equal(calculateAgendaStatus(a, Q, B(2000)), AgendaStatus.ENDED);
});

test("voting period running -> VOTING, not awaiting first vote", () => {
  assert.equal(calculateAgendaStatus(voting, Q, B(2500)), AgendaStatus.VOTING);
  assert.equal(isAwaitingFirstVote(voting, B(2500)), false);
});

test("voting over, accepted, within execution limit -> WAITING_EXEC", () => {
  const a = { ...voting, status: AgendaStatus.WAITING_EXEC, countingYes: B(2) };
  assert.equal(calculateAgendaStatus(a, Q, B(3000)), AgendaStatus.WAITING_EXEC);
  assert.equal(calculateAgendaStatus(a, Q, B(4001)), AgendaStatus.ENDED);
});

test("voting over, rejected or no quorum -> ENDED", () => {
  assert.equal(calculateAgendaStatus({ ...voting, countingNo: B(2) }, Q, B(3500)), AgendaStatus.ENDED);
  assert.equal(calculateAgendaStatus({ ...voting, countingYes: B(1) }, Q, B(3500)), AgendaStatus.ENDED);
});

test("executed -> EXECUTED", () => {
  const a = { ...voting, status: AgendaStatus.EXECUTED, executed: true, executedTimestamp: B(3100), countingYes: B(2) };
  assert.equal(calculateAgendaStatus(a, Q, B(3200)), AgendaStatus.EXECUTED);
});

test("mainnet agendas #0-#15 match the contract's isVotableStatus / canExecuteAgenda", () => {
  const f = JSON.parse(fs.readFileSync(path.join(here, "fixtures/mainnet-agendas.json"), "utf8"));
  const now = B(f.blockTimestamp);
  assert.equal(f.agendas.length, 16);
  for (const r of f.agendas) {
    const a = {
      status: r.status,
      noticeEndTimestamp: B(r.noticeEnd),
      votingStartedTimestamp: B(r.votingStart),
      votingEndTimestamp: B(r.votingEnd),
      executableLimitTimestamp: B(r.execLimit),
      executedTimestamp: B(r.executedTs),
      executed: r.executed,
      countingYes: B(r.yes),
      countingNo: B(r.no),
      countingAbstain: B(r.abstain),
    };
    const s = calculateAgendaStatus(a, B(f.quorum), now);
    assert.equal(s === AgendaStatus.VOTING, r.votable, `#${r.id} votable`);
    assert.equal(s === AgendaStatus.WAITING_EXEC, r.canExec, `#${r.id} executable`);
    if (r.executed) assert.equal(s, AgendaStatus.EXECUTED, `#${r.id}`);
    else if (r.status === AgendaStatus.ENDED) assert.equal(s, AgendaStatus.ENDED, `#${r.id}`);
  }
  const a15 = f.agendas.find((r) => r.id === 15);
  assert.equal(a15.status, AgendaStatus.NOTICE);
  assert.equal(a15.votable, true);
});
