import type { Pairing } from "./pairing";
import {
  PROTOCOL_VERSION,
  type CheckRequest,
  type CheckResponse,
  type HelloResponse,
  type ManifestItem,
  type WebCodeResponse,
} from "./protocol";

/** A request the server answered with an error, as opposed to one that never got through. */
export class ServerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** React Native's fetch waits forever by default, as it would on a computer that fell asleep mid-request. */
export const REQUEST_TIMEOUT_MS = 30_000;

async function request<T>(
  pairing: Pairing,
  path: string,
  { signal, ...init }: Omit<RequestInit, "signal"> & { signal?: AbortSignal } = {},
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener("abort", abort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort();
  }, timeoutMs);
  try {
    const res = await fetch(pairing.url + path, {
      ...init,
      signal: controller.signal,
      headers: { Authorization: `Bearer ${pairing.token}`, "Content-Type": "application/json", ...init.headers },
    });
    if (!res.ok) throw new ServerError(res.status, errorMessage(res.status, await res.text()));
    return (await res.json()) as T;
  } catch (e) {
    if (timedOut && !(e instanceof ServerError)) throw new Error(`${pairing.name} stopped answering.`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** The message to show for a failed request: the server's own `{ error }` when it sent one. */
export function errorMessage(status: number, body: string): string {
  if (status === 401) return "Photomap no longer accepts this phone. Scan the code in Library → Phone sync again.";
  try {
    const { error } = JSON.parse(body) as { error?: unknown };
    if (typeof error === "string") return error;
  } catch {
    // Not JSON, e.g. a proxy's error page.
  }
  return `Photomap answered ${status}.`;
}

export async function hello(pairing: Pairing, signal?: AbortSignal): Promise<HelloResponse> {
  const res = await request<HelloResponse>(pairing, "/api/sync/hello", { signal });
  if (res.protocol !== PROTOCOL_VERSION) {
    throw new Error("Photomap and this app speak different sync versions. Update the older one.");
  }
  return res;
}

/** A one-time link that signs the phone's browser in to the Photomap web app. */
export async function webLink(pairing: Pairing): Promise<string> {
  const res = await request<WebCodeResponse>(pairing, "/api/sync/web-code", { method: "POST" });
  return pairing.url + res.path;
}

export async function check(
  pairing: Pairing,
  items: ManifestItem[],
  signal?: AbortSignal,
  timeoutMs?: number,
): Promise<string[]> {
  const body: CheckRequest = { items };
  const init = { method: "POST", body: JSON.stringify(body), signal };
  const res = await request<CheckResponse>(pairing, "/api/sync/check", init, timeoutMs);
  return res.missing;
}
