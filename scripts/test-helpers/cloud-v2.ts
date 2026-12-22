/**
 * The REST v2 answers a Cloud page read makes, built from the v1-shaped page a
 * fixture describes (`GET /content/{id}` answers 410 on Cloud).
 */
export interface FixturePageShape {
  id: string;
  title?: string;
  version?: { number: number; when?: string };
  space?: { key: string };
  ancestors?: Array<{ id: string; title: string; type?: string }>;
  body?: unknown;
  metadata?: { labels?: { results: unknown[] } };
  _links?: Record<string, string>;
}

/** `undefined` when the request is not part of a page read. */
export function cloudPageRead(
  input: string,
  pageFor: (id: string) => FixturePageShape | undefined,
): Response | undefined {
  const url = new URL(input);
  const path = url.pathname.replace(/^\/wiki/, "");
  const space = /^\/api\/v2\/spaces\/([^/]+)$/.exec(path);
  if (space) return Response.json({ key: decodeURIComponent(space[1]!) });
  if (path === "/api/v2/pages" && url.searchParams.has("id")) {
    const results = url.searchParams.get("id")!.split(",").flatMap((id) => {
      const title = pageFor(id)?.title;
      return title ? [{ id, title }] : [];
    });
    return Response.json({ results });
  }
  const match = /^\/api\/v2\/pages\/([^/]+)(\/ancestors)?$/.exec(path);
  const page = match ? pageFor(match[1]!) : undefined;
  if (!page) return undefined;
  if (match![2]) {
    return Response.json({ results: (page.ancestors ?? []).map(({ id, type }) => ({ id, type: type ?? "page" })) });
  }
  // ADF reads are the fixture's own.
  if (url.searchParams.get("body-format") === "atlas_doc_format") return undefined;
  return Response.json({
    id: page.id,
    title: page.title ?? page.id,
    version: page.version && { number: page.version.number, createdAt: page.version.when },
    spaceId: page.space?.key ?? "DOCSY",
    body: page.body,
    labels: page.metadata?.labels,
    _links: page._links,
  });
}
