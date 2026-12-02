import assert from "node:assert/strict";
import { test } from "node:test";
import { ReaderRefused, searchReader } from "./reader-golden.ts";

const client = { baseUrl: "https://agentcard.test", bearer: async () => "token" } as never;
const READ = { status: "read", reading: { asks: [{ intent: "buy", likeliest: { kind: "product", details: { productType: "socks", brand: "Bombas", quantity: 1, mustHaves: [], niceToHaves: [] } } }] } };

function answering(...answers: Array<{ status: number; body?: unknown }>) {
  const sent: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) });
    const next = answers.shift()!;
    return { status: next.status, ok: next.status < 300, json: async () => next.body };
  }) as never;
  return sent;
}

test("an ask is read by Agentcard's search reader and folded into the labels' shape", async () => {
  const sent = answering({ status: 200, body: READ });
  const reading = await searchReader(client)("bombas socks");
  assert.equal(sent[0]!.url, "https://agentcard.test/buy/v1/evals/read-ask");
  assert.deepEqual(sent[0]!.body, { message: "bombas socks" });
  assert.equal(reading?.intent, "buy");
  assert.equal(reading?.items?.[0]?.brand, "Bombas");
});

test("an ask the reader left unread is read once more, and twice unread is no reading", async () => {
  answering({ status: 200, body: { status: "unread", reading: null } }, { status: 200, body: READ });
  assert.equal((await searchReader(client)("socks"))?.intent, "buy");
  answering({ status: 502 }, { status: 200, body: { status: "unread", reading: null } });
  assert.equal(await searchReader(client)("socks"), null);
});

test("a client Agentcard does not read asks for is told so, and the eval skips on it", async () => {
  answering({ status: 403, body: { error: "evals_only" } });
  await assert.rejects(searchReader(client)("socks"), ReaderRefused);
});

test("a dropped connection is tried once more, and an ask whose two tries both drop is no reading", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    if (calls === 1) throw new TypeError("fetch failed");
    return { status: 200, ok: true, json: async () => READ };
  }) as never;
  assert.equal((await searchReader(client)("socks"))?.intent, "buy");
  globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as never;
  assert.equal(await searchReader(client)("socks"), null);
});
