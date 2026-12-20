import { afterEach, expect, test } from "bun:test";
import { check, ServerError } from "./api";

let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
  void server?.stop(true);
  server = null;
});

function pairing(fetch: () => Response | Promise<Response>) {
  server = Bun.serve({ port: 0, fetch });
  return { v: 1 as const, url: `http://127.0.0.1:${server.port}`, token: "t", name: "MacBook" };
}
const never = () => new Promise<Response>(() => {});

test("a computer that takes the request and goes quiet doesn't hold it open", async () => {
  await expect(check(pairing(never), [], undefined, 30)).rejects.toThrow("MacBook stopped answering.");
});

test("nor does one that goes quiet halfway through its answer", async () => {
  const half = () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('{"missing":'));
        },
      }),
    );
  await expect(check(pairing(half), [], undefined, 50)).rejects.toThrow("MacBook stopped answering.");
});

test("the caller can still stop a request, before or during it", async () => {
  const to = pairing(never);
  const during = new AbortController();
  const request = check(to, [], during.signal, 5_000);
  during.abort();
  await expect(request).rejects.toThrow(/abort/i);
  await expect(check(to, [], AbortSignal.abort(), 5_000)).rejects.toThrow(/abort/i);
});

test("answers and server errors come through unchanged", async () => {
  expect(await check(pairing(() => Response.json({ missing: ["1"] })), [])).toEqual(["1"]);
  void server?.stop(true);
  const refused = check(pairing(() => Response.json({ error: "No space left" }, { status: 503 })), []);
  await expect(refused).rejects.toThrow("No space left");
  await expect(refused).rejects.toBeInstanceOf(ServerError);
});
