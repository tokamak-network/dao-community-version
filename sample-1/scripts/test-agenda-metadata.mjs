// Unit tests for lib/agenda-metadata.ts (node:test, fetch is mocked; no network).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const js = ts.transpileModule(fs.readFileSync(path.join(here, "../lib/agenda-metadata.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agenda-metadata-")), "agenda-metadata.mjs");
fs.writeFileSync(tmp, js);
const m = await import(pathToFileURL(tmp).href);

function mockFetch(handler) {
  const calls = [];
  const f = async (url, init) => { calls.push(url); return handler(url, init); };
  f.calls = calls;
  return f;
}
const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

beforeEach(() => m.clearAgendaMetadataCache());

test("reads raw.githubusercontent.com, never api.github.com", async () => {
  const f = mockFetch(() => res(200, { title: "T" }));
  await m.fetchAgendaMetadata(15, "mainnet", f);
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0], /^https:\/\/raw\.githubusercontent\.com\/tokamak-network\/dao-agenda-metadata-repository\/main\/data\/agendas\/mainnet\/agenda-15\.json$/);
});

test("200 -> found and cached (one request for repeated reads)", async () => {
  const f = mockFetch(() => res(200, { title: "DAOContractUpgrade" }));
  const a = await m.fetchAgendaMetadata(15, "mainnet", f);
  const b = await m.fetchAgendaMetadata(15, "mainnet", f);
  assert.equal(a.status, "found");
  assert.equal(b.metadata.title, "DAOContractUpgrade");
  assert.equal(f.calls.length, 1);
});

test("concurrent reads share one request", async () => {
  const f = mockFetch(async () => { await new Promise(r => setTimeout(r, 20)); return res(200, { title: "x" }); });
  await Promise.all([m.fetchAgendaMetadata(14, "mainnet", f), m.fetchAgendaMetadata(14, "mainnet", f)]);
  assert.equal(f.calls.length, 1);
});

test("404 -> missing, remembered as known missing", async () => {
  const f = mockFetch(() => res(404));
  assert.equal((await m.fetchAgendaMetadata(8, "mainnet", f)).status, "missing");
  assert.equal(m.isAgendaMetadataKnownMissing(8, "mainnet"), true);
  await m.fetchAgendaMetadata(8, "mainnet", f);
  assert.equal(f.calls.length, 1);
});

test("missing expires so a newly added file is found later", async () => {
  const f = mockFetch(() => res(404));
  await m.fetchAgendaMetadata(16, "mainnet", f);
  const later = Date.now() + m.MISSING_TTL_MS + 1;
  assert.equal(m.isAgendaMetadataKnownMissing(16, "mainnet", later), false);
});

for (const [name, handler] of [
  ["429", () => res(429)],
  ["403", () => res(403)],
  ["500", () => res(500)],
  ["network error / blocked", () => { throw new TypeError("Failed to fetch"); }],
  ["bad JSON", () => ({ status: 200, ok: true, json: async () => { throw new SyntaxError("bad"); } })],
]) {
  test(`${name} -> error, not cached, not treated as missing`, async () => {
    const f = mockFetch(handler);
    assert.equal((await m.fetchAgendaMetadata(11, "mainnet", f)).status, "error");
    assert.equal(m.isAgendaMetadataKnownMissing(11, "mainnet"), false);
    const ok = mockFetch(() => res(200, { title: "DepositManagerAddition" }));
    assert.equal((await m.fetchAgendaMetadata(11, "mainnet", ok)).status, "found");
    assert.equal(ok.calls.length, 1);
  });
}

test("timeout -> error", async () => {
  const f = mockFetch((url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => orig(fn, ms === m.FETCH_TIMEOUT_MS ? 5 : ms, ...rest);
  try {
    assert.equal((await m.fetchAgendaMetadata(12, "mainnet", f)).status, "error");
  } finally { globalThis.setTimeout = orig; }
});

test("network names are normalized", async () => {
  const f = mockFetch(() => res(404));
  await m.fetchAgendaMetadata(1, "ethereum", f);
  await m.fetchAgendaMetadata(2, "Sepolia", f);
  assert.match(f.calls[0], /\/mainnet\/agenda-1\.json$/);
  assert.match(f.calls[1], /\/sepolia\/agenda-2\.json$/);
});
