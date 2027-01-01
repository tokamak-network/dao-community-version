// Helpers for the static (no server) build, e.g. Cloudflare Pages.
//
// When NEXT_PUBLIC_STATIC_EXPORT=true, `next build` produces a static site in `out/`
// and the app/api route handlers are not built. Features that used those routes
// switch to browser-only alternatives:
//   - metadata-range: the browser reads the GitHub contents API directly.
//   - submit-pr:      no server token; the user opens the PR on GitHub themselves.
//   - simulate:       not available (it needs a local Hardhat fork and a Node server).

export const IS_STATIC_EXPORT = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";

export const METADATA_REPO = {
  owner: "tokamak-network",
  repo: "dao-agenda-metadata-repository",
  branch: "main",
} as const;

export const METADATA_REPO_URL = `https://github.com/${METADATA_REPO.owner}/${METADATA_REPO.repo}`;

// Placeholder segment used for the single pre-rendered agenda detail page in a static build.
// `public/_redirects` rewrites every /agenda/<id> to this page; the page then reads the
// real id from the browser URL.
export const STATIC_AGENDA_PLACEHOLDER_ID = "_";

export function normalizeMetadataNetwork(network: string): string {
  if (network === "ethereum" || network === "Ethereum") return "mainnet";
  if (network === "Sepolia") return "sepolia";
  return network;
}

/**
 * Browser-side equivalent of GET /api/metadata-range.
 * Returns the agenda ids in [startId, endId] that have a metadata file in the repository.
 * Uses the unauthenticated GitHub REST API (60 requests per hour per visitor IP).
 */
export async function fetchMetadataIdsInRange(
  network: string,
  startId: number,
  endId: number
): Promise<number[]> {
  const net = normalizeMetadataNetwork(network);
  const response = await fetch(
    `https://api.github.com/repos/${METADATA_REPO.owner}/${METADATA_REPO.repo}/contents/data/agendas/${net}?ref=${METADATA_REPO.branch}`,
    { headers: { Accept: "application/vnd.github.v3+json" } }
  );
  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status}`);
  }
  const files: Array<{ name?: string }> = await response.json();
  const ids = new Set<number>();
  for (const file of files) {
    if (file.name && file.name.startsWith("agenda-") && file.name.endsWith(".json")) {
      const id = parseInt(file.name.replace("agenda-", "").replace(".json", ""));
      if (!isNaN(id)) ids.add(id);
    }
  }
  return Array.from(ids)
    .filter((id) => id >= startId && id <= endId)
    .sort((a, b) => a - b);
}

// Keep the prefilled GitHub URL well under common URL length limits.
const MAX_PREFILL_URL_LENGTH = 7000;

/**
 * Link to GitHub's "create new file" page in the metadata repository with the file
 * name (and, if short enough, the content) filled in. Users without write access are
 * asked by GitHub to fork, and GitHub then offers to open a pull request.
 * No token is involved; the user signs in to GitHub in their own browser.
 */
export function buildMetadataPrLink(
  network: string,
  agendaId: number | string,
  json: string
): { url: string; contentPrefilled: boolean } {
  // Directory in the path, file name in ?filename= (GitHub's documented "new file" URL form).
  const base = `${METADATA_REPO_URL}/new/${METADATA_REPO.branch}/data/agendas/${normalizeMetadataNetwork(
    network
  )}?filename=${encodeURIComponent(`agenda-${agendaId}.json`)}`;
  const withValue = `${base}&value=${encodeURIComponent(json)}`;
  if (withValue.length <= MAX_PREFILL_URL_LENGTH) {
    return { url: withValue, contentPrefilled: true };
  }
  return { url: base, contentPrefilled: false };
}
