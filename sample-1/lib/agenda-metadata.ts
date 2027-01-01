// Agenda metadata loader.
//
// Reads data/agendas/<network>/agenda-<id>.json from raw.githubusercontent.com directly.
// It does not use the GitHub REST API (api.github.com), which allows only 60 unauthenticated
// requests per hour per IP address; raw file downloads are served from GitHub's CDN
// (Cache-Control: max-age=300).
//
// - 200  -> "found" (cached in memory for FOUND_TTL_MS)
// - 404  -> "missing": this agenda has no metadata file (cached for MISSING_TTL_MS, so a file
//           added to the repository later shows up without redeploying the site)
// - anything else (blocked, timeout, 429, 5xx, bad JSON) -> "error": temporary, not cached,
//           so it is retried later instead of being treated as "no metadata".

export type AgendaMetadataFetchResult<T = any> =
  | { status: "found"; metadata: T }
  | { status: "missing" }
  | { status: "error"; reason: string };

const RAW_BASE_URL =
  "https://raw.githubusercontent.com/tokamak-network/dao-agenda-metadata-repository/main/data/agendas/";

export const FOUND_TTL_MS = 5 * 60 * 1000;
export const MISSING_TTL_MS = 5 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 10 * 1000;

type CacheEntry = { result: AgendaMetadataFetchResult; at: number };

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<AgendaMetadataFetchResult>>();

function normalizeNetwork(network: string): string {
  if (network === "ethereum" || network === "Ethereum") return "mainnet";
  if (network === "Sepolia") return "sepolia";
  return network;
}

export function agendaMetadataUrl(agendaId: number, network: string): string {
  return `${RAW_BASE_URL}${normalizeNetwork(network)}/agenda-${agendaId}.json`;
}

function cacheKey(agendaId: number, network: string): string {
  return `${normalizeNetwork(network)}:${agendaId}`;
}

function freshEntry(key: string, now: number): CacheEntry | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  const ttl = entry.result.status === "found" ? FOUND_TTL_MS : MISSING_TTL_MS;
  if (now - entry.at > ttl) {
    cache.delete(key);
    return undefined;
  }
  return entry;
}

/** True only when the repository answered 404 for this agenda recently. */
export function isAgendaMetadataKnownMissing(agendaId: number, network: string, now: number = Date.now()): boolean {
  return freshEntry(cacheKey(agendaId, network), now)?.result.status === "missing";
}

/** Forget cached results (all, or one agenda) so the next read goes to the network. */
export function clearAgendaMetadataCache(agendaId?: number, network?: string): void {
  if (agendaId === undefined || network === undefined) {
    cache.clear();
    return;
  }
  cache.delete(cacheKey(agendaId, network));
}

export async function fetchAgendaMetadata<T = any>(
  agendaId: number,
  network: string,
  fetchImpl: typeof fetch = fetch
): Promise<AgendaMetadataFetchResult<T>> {
  const key = cacheKey(agendaId, network);
  const cached = freshEntry(key, Date.now());
  if (cached) return cached.result as AgendaMetadataFetchResult<T>;

  const pending = inflight.get(key);
  if (pending) return pending as Promise<AgendaMetadataFetchResult<T>>;

  const request = (async (): Promise<AgendaMetadataFetchResult> => {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS) : undefined;
    try {
      const response = await fetchImpl(agendaMetadataUrl(agendaId, network), {
        signal: controller?.signal,
      });
      if (response.status === 404) {
        const result: AgendaMetadataFetchResult = { status: "missing" };
        cache.set(key, { result, at: Date.now() });
        return result;
      }
      if (!response.ok) {
        return { status: "error", reason: `HTTP ${response.status}` };
      }
      const metadata = await response.json();
      const result: AgendaMetadataFetchResult = { status: "found", metadata };
      cache.set(key, { result, at: Date.now() });
      return result;
    } catch (error) {
      return { status: "error", reason: error instanceof Error ? error.message : String(error) };
    } finally {
      if (timer) clearTimeout(timer);
      inflight.delete(key);
    }
  })();

  inflight.set(key, request);
  return request as Promise<AgendaMetadataFetchResult<T>>;
}
