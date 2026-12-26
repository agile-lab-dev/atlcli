import { afterEach, describe, expect, test } from "bun:test";
import type { Profile } from "@atlcli/core";
import { ConfluenceClient } from "./client.js";

// Confluence Cloud answers 410 Gone to v1 `GET /content…`. Every Cloud read
// goes through v2 and must keep the result shape the v1 read produced.

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const profile: Profile = {
  name: "synthetic-cloud",
  baseUrl: "https://example.atlassian.net",
  deploymentType: "cloud",
  auth: { type: "apiToken", email: "fixture@example.invalid", token: "fixture-token" },
};

const page = (id: string, title: string, extra: object = {}) => ({
  id,
  title,
  status: "current",
  spaceId: "55",
  version: { number: 7, createdAt: "2026-01-02T00:00:00.000Z", authorId: "editor" },
  authorId: "author",
  createdAt: "2026-01-01T00:00:00.000Z",
  _links: { base: "https://example.atlassian.net/wiki", webui: `/spaces/DOC/pages/${id}`, tinyui: "/x/a" },
  ...extra,
});

const GONE = { message: "GoneException: This deprecated endpoint has been removed." };

/** Serve v2 by path (without `/wiki`); every v1 content read answers 410. */
function serve(routes: Record<string, unknown>, failures: Record<string, number> = {}): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/wiki/, "");
    calls.push(path);
    if (path in failures) return Response.json({}, { status: failures[path]! });
    if (path in routes) return Response.json(routes[path]);
    if (/^\/rest\/api\/content(\/[^/]+)?(\/child\/.*)?$/.test(path)) return Response.json(GONE, { status: 410 });
    return Response.json({ message: "not found" }, { status: 404 });
  }) as typeof fetch;
  return calls;
}

const routes = {
  "/api/v2/pages/3": page("3", "Leaf", {
    body: { storage: { value: "<p>x</p>" } },
    labels: { results: [{ name: "a", prefix: "global", id: "9" }], meta: { hasMore: false } },
    properties: { results: [{ key: "editor", value: "v2" }], meta: { hasMore: false } },
  }),
  "/api/v2/spaces/55": { id: "55", key: "DOC" },
  "/api/v2/pages/3/ancestors": { results: [{ id: "1", type: "page" }, { id: "2", type: "folder" }] },
  "/api/v2/pages": { results: [page("1", "Home")], _links: {} },
  "/api/v2/folders/2": { id: "2", title: "Folder" },
  "/rest/api/user": { accountId: "author", displayName: "Ada" },
};

describe("Cloud content reads", () => {
  test("getPageDetails keeps the v1 shape", async () => {
    serve(routes);
    expect(await new ConfluenceClient(profile).getPageDetails("3")).toMatchObject({
      id: "3",
      title: "Leaf",
      version: 7,
      spaceKey: "DOC",
      storage: "<p>x</p>",
      url: "https://example.atlassian.net/wiki/spaces/DOC/pages/3",
      tinyUrl: "https://example.atlassian.net/wiki/x/a",
      parentId: "2",
      ancestors: [{ id: "1", title: "Home" }, { id: "2", title: "Folder" }],
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-02T00:00:00.000Z",
      createdBy: { displayName: "Ada" },
      labels: ["a"],
      editorVersion: "v2",
    });
  });

  test("labels and properties cut short are read in full", async () => {
    const calls = serve({
      ...routes,
      "/api/v2/pages/3": page("3", "Leaf", { labels: { results: [], meta: { hasMore: true } }, properties: { results: [], meta: { hasMore: true } } }),
      "/rest/api/content/3/label": { results: [{ name: "z" }] },
      "/api/v2/pages/3/properties": { results: [{ key: "editor", value: "v1" }] },
    });
    expect(await new ConfluenceClient(profile).getPageDetails("3")).toMatchObject({ labels: ["z"], editorVersion: "v1" });
    expect(calls).toContain("/rest/api/content/3/label");
  });

  test("a blog post is found when there is no page with the id", async () => {
    serve({
      "/api/v2/blogposts/4": page("4", "Post", { body: { storage: { value: "<p>b</p>" } } }),
      "/api/v2/spaces/55": { key: "DOC" },
    });
    expect(await new ConfluenceClient(profile).getPage("4")).toMatchObject({
      type: "blogpost",
      storage: "<p>b</p>",
      ancestors: [],
      parentId: null,
    });
  });

  test("a trashed page is a 404, as it was on v1", async () => {
    serve({ "/api/v2/pages/3": page("3", "Gone", { status: "trashed" }) });
    await expect(new ConfluenceClient(profile).getPage("3")).rejects.toMatchObject({ status: 404 });
  });

  test("children carry version, space, ancestors and position order", async () => {
    serve({
      ...routes,
      "/api/v2/pages/3/direct-children": {
        results: [
          { id: "8", type: "page", status: "current", title: "B", childPosition: 2 },
          { id: "9", type: "folder", status: "current", title: "F", childPosition: 0 },
          { id: "7", type: "page", status: "current", title: "A", childPosition: 1 },
        ],
      },
      "/api/v2/pages": { results: [page("1", "Home"), page("7", "A"), page("8", "B")] },
    });
    const children = await new ConfluenceClient(profile).getChildrenWithPosition("3");
    expect(children.map((c) => [c.id, c.version, c.spaceKey, c.position])).toEqual([
      ["7", 7, "DOC", 1],
      ["8", 7, "DOC", 2],
    ]);
    expect(children[0]!.ancestors!.map((a) => a.id)).toEqual(["1", "2", "3"]);
  });

  test("attachments follow the cursor and keep the v1 fields", async () => {
    let call = 0;
    globalThis.fetch = (async () => {
      const first = call++ === 0;
      return Response.json({
        results: [{
          id: first ? "att1" : "att2",
          title: "a.png",
          mediaType: "image/png",
          fileSize: 3,
          version: { number: 2, createdAt: "2026-01-02T00:00:00.000Z" },
          downloadLink: "/rest/api/content/3/child/attachment/att1/download",
        }],
        _links: first ? { next: "/wiki/api/v2/pages/3/attachments?cursor=n" } : {},
      });
    }) as unknown as typeof fetch;
    const list = await new ConfluenceClient(profile).listAttachments("3");
    expect(list.map((a) => a.id)).toEqual(["att1", "att2"]);
    expect(list[0]).toMatchObject({
      filename: "a.png",
      mediaType: "image/png",
      fileSize: 3,
      version: 2,
      pageId: "3",
      downloadUrl: "/rest/api/content/3/child/attachment/att1/download",
    });
  });

  test("an ancestor this account cannot read is left out", async () => {
    serve(routes, { "/api/v2/folders/2": 403 });
    expect((await new ConfluenceClient(profile).getPage("3")).ancestors).toEqual([{ id: "1", title: "Home" }]);
  });

  test("a failed read reads like the v1 one, which callers match on", async () => {
    serve({});
    await expect(new ConfluenceClient(profile).getPage("3")).rejects.toThrow("Confluence API error (404)");
  });

  test("a transient author lookup failure does not blank the name", async () => {
    serve(routes, { "/rest/api/user": 400 });
    await expect(new ConfluenceClient(profile).getPageDetails("3")).rejects.toThrow("400");
  });

  test("v2 reads reach the transport observer", async () => {
    serve(routes);
    const events: string[] = [];
    await new ConfluenceClient(profile, { observeTransport: (e) => events.push(e.type) }).getPage("3");
    expect(events.filter((type) => type === "response").length).toBeGreaterThan(1);
  });

  test("attachment pages are capped at what v2 accepts", async () => {
    let requested = "";
    globalThis.fetch = (async (input: string | URL | Request) => {
      requested = String(input);
      return Response.json({ results: [] });
    }) as typeof fetch;
    await new ConfluenceClient(profile).listAttachments("3", { limit: 500 });
    expect(requested).toContain("limit=250");
    expect(requested).toContain("status=current");
  });

  test("a 410 error says why, even where bodies are withheld", async () => {
    globalThis.fetch = (async () => Response.json(GONE, { status: 410 })) as unknown as typeof fetch;
    await expect(new ConfluenceClient(profile).getPage("3")).rejects.toThrow("deprecated endpoint");
  });
});

describe("Cloud content writes", () => {
  /** Answer v2 writes; any v1 content write answers 410. */
  function record(): { method: string; path: string; body: any }[] {
    const calls: { method: string; path: string; body: any }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname.replace(/^\/wiki/, "");
      const method = init?.method ?? "GET";
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path.startsWith("/rest/api/content") && !path.includes("/move/")) return Response.json(GONE, { status: 410 });
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (path === "/rest/api/space") return Response.json({ results: [{ id: 55, key: "DOC" }] });
      if (path === "/api/v2/spaces/55") return Response.json({ id: "55", key: "DOC" });
      if (path.endsWith("/ancestors")) return Response.json({ results: [] });
      return Response.json(page("3", "Leaf"));
    }) as typeof fetch;
    return calls;
  }
  const writes = (calls: ReturnType<typeof record>) =>
    calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);

  test("create, update, delete and move avoid the removed v1 endpoints", async () => {
    const calls = record();
    const client = new ConfluenceClient(profile);
    const created = await client.createPage({ spaceKey: "DOC", title: "Leaf", storage: "<p>x</p>", parentId: "1" });
    const updated = await client.updatePage({ id: "3", title: "Leaf", storage: "<p>y</p>", version: 8 });
    await client.deletePage("3");
    await client.movePage("3", "1");

    expect(created).toMatchObject({ id: "3", spaceKey: "DOC", version: 7 });
    expect(updated.spaceKey).toBe("DOC");
    expect(writes(calls)).toEqual([
      "POST /api/v2/pages",
      "PUT /api/v2/pages/3",
      "DELETE /api/v2/pages/3",
      "PUT /rest/api/content/3/move/append/1",
    ]);
    expect(calls.find((c) => c.method === "PUT")!.body).toMatchObject({
      version: { number: 8 },
      body: { representation: "storage", value: "<p>y</p>" },
    });
  });
});
