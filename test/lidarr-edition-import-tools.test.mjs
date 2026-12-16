import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let api, requests, album;
const flac = { quality: { id: 6, name: "FLAC" }, revision: { version: 1 } };
const release = { guid: "g1", indexerId: 3, indexer: "Tidarr", title: "Soundgarden - Superunknown", size: 1000, quality: flac, rejected: false, rejections: [], downloadAllowed: true, downloadUrl: "http://x/?apikey=secret" };

before(async () => {
  api = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://stub");
      const body = raw ? JSON.parse(raw) : undefined;
      const p = url.pathname.replace("/api/v1", "");
      requests.push({ method: req.method, path: p, query: Object.fromEntries(url.searchParams), body });
      const send = (d, s = 200) => { res.statusCode = s; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(d)); };
      if (p === "/album/5" && req.method === "GET") return send(album);
      if (p === "/album/5" && req.method === "PUT") { album = body; return send(album, 202); }
      if (p === "/album/monitor") return send(body.albumIds.map(id => ({ id, title: "A", monitored: body.monitored })), 202);
      if (p === "/artist/editor") return send([], 202);
      if (p === "/artist/20") return send({ id: 20, artistName: "S", monitored: true, monitorNewItems: "none" });
      if (p === "/track") return send([{ id: 102, title: "Two", mediumNumber: 1, absoluteTrackNumber: 2, hasFile: true }, { id: 101, title: "One", mediumNumber: 1, absoluteTrackNumber: 1, hasFile: false }]);
      if (p === "/release" && req.method === "GET") return send([release, { ...release, guid: "g2", rejected: true, rejections: ["Not an upgrade"] }]);
      if (p === "/release") return send({});
      if (p === "/manualimport") return send([{ path: "/archive/01.mp3", size: 5, quality: flac, tracks: [], rejections: [{ reason: "Has missing tracks" }] }, { path: "/archive/02.mp3", size: 5, quality: flac }]);
      if (p === "/command") return send({ id: 9, name: body.name, status: "queued" }, 201);
      return send({}, 404);
    });
  });
  await new Promise(r => api.listen(0, "127.0.0.1", r));
});
after(() => api.close());
beforeEach(() => {
  requests = [];
  album = { id: 5, artistId: 20, title: "Superunknown", monitored: false, anyReleaseOk: true, overview: "keep me", releases: [
    { id: 51, title: "CD", trackCount: 16, monitored: true, media: [{ mediumNumber: 1 }] },
    { id: 52, title: "Deluxe", trackCount: 70, monitored: false, media: [{ mediumNumber: 1 }] },
  ] };
});

async function call(name, args) {
  const client = new Client({ name: "t", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
    env: { PATH: process.env.PATH, MCP_TRANSPORT: "stdio", LIDARR_URL: `http://127.0.0.1:${api.address().port}`, LIDARR_API_KEY: "test" } }));
  try {
    const r = await client.callTool({ name, arguments: args });
    let data = r.content[0].text;
    try { data = JSON.parse(data); } catch {}
    return { isError: r.isError === true, data };
  } finally { await client.close(); }
}
const writes = () => requests.filter(r => r.method !== "GET");

test("editions are listed and one can be selected, keeping other album fields", async () => {
  assert.deepEqual((await call("lidarr_get_album_editions", { albumId: 5 })).data.editions.map(e => [e.id, e.selected]), [[51, true], [52, false]]);
  const { data } = await call("lidarr_set_album_edition", { albumId: 5, releaseId: 52, confirmed: true });
  assert.equal(data.before.id, 51);
  assert.equal(data.after.id, 52);
  const put = writes()[0].body;
  assert.deepEqual(put.releases.map(r => r.monitored), [false, true]);
  assert.equal(put.anyReleaseOk, false);
  assert.equal(put.overview, "keep me");
  assert.equal(put.monitored, false);
  assert.deepEqual(put.releases[1].media, [{ mediumNumber: 1 }]);
});

test("an edition of another album is refused", async () => {
  assert.equal((await call("lidarr_set_album_edition", { albumId: 5, releaseId: 99, confirmed: true })).isError, true);
  assert.equal(writes().length, 0);
});

test("monitoring tools send only what was asked", async () => {
  await call("lidarr_set_album_monitoring", { albumIds: [5, 6], monitored: true, confirmed: true });
  await call("lidarr_set_artist_monitoring", { artistId: 20, monitorNewItems: "none", confirmed: true });
  assert.deepEqual(writes().map(r => r.body), [{ albumIds: [5, 6], monitored: true }, { artistIds: [20], monitorNewItems: "none" }]);
  assert.equal((await call("lidarr_set_album_monitoring", { albumIds: [], monitored: true, confirmed: true })).isError, true);
  assert.equal((await call("lidarr_set_artist_monitoring", { artistId: 20, confirmed: true })).isError, true);
});

test("release search downloads nothing and leaves out download URLs", async () => {
  const { data } = await call("lidarr_search_releases", { albumId: 5 });
  assert.equal(data.approved, 1);
  assert.doesNotMatch(JSON.stringify(data), /apikey/);
  assert.equal(writes().length, 0);
});

test("grab needs rejections acknowledged exactly", async () => {
  const g = { albumId: 5, indexerId: 3, confirmed: true };
  assert.equal((await call("lidarr_grab_release", { ...g, guid: "g2" })).isError, true);
  assert.equal(writes().length, 0);
  assert.equal((await call("lidarr_grab_release", { ...g, guid: "g2", acknowledgedRejections: ["Not an upgrade"] })).isError, false);
  await call("lidarr_grab_release", { ...g, guid: "g1" });
  assert.deepEqual(writes().map(r => r.body.guid), ["g2", "g1"]);
});

test("tracks are listed in order", async () => {
  const { data } = await call("lidarr_get_album_tracks", { releaseId: 51 });
  assert.deepEqual(data.tracks.map(t => t.id), [101, 102]);
  assert.equal(requests[0].query.albumReleaseId, "51");
});

const base = { folder: "/archive", artistId: 20, albumId: 5, releaseId: 51, confirmed: true };
test("manual import copies by default with the scanned quality", async () => {
  const { data } = await call("lidarr_manual_import", { ...base, files: [{ path: "/archive/01.mp3", trackIds: [101] }] });
  assert.equal(data.submitted, true);
  assert.deepEqual(writes()[0].body, { name: "ManualImport", importMode: "copy", replaceExistingFiles: false,
    files: [{ path: "/archive/01.mp3", artistId: 20, albumId: 5, albumReleaseId: 51, trackIds: [101], quality: flac, indexerFlags: 0, disableReleaseSwitching: true }] });
});

test("manual import refuses unsafe selections", async () => {
  const f = (path, ...trackIds) => ({ path, trackIds });
  for (const bad of [
    { files: [f("/archive/02.mp3", 102)] },                              // track already has a file
    { files: [f("/archive/01.mp3", 999)] },                              // not on this edition
    { files: [f("/archive/zz.mp3", 101)] },                              // not in the scan
    { files: [f("/archive/01.mp3", 101), f("/archive/02.mp3", 101)] },   // track used twice
    { files: [] },
    { files: [f("/archive/01.mp3")] },                                   // no track
    { files: [{ path: "/archive/01.mp3" }] },
    { files: [f("/archive/01.mp3", 101)], releaseId: 52 },               // edition not selected
    { files: [f("/archive/01.mp3", 101)], artistId: 21 },                // wrong artist
  ]) assert.equal((await call("lidarr_manual_import", { ...base, ...bad })).isError, true, JSON.stringify(bad));
  assert.equal(writes().length, 0);
});

test("every write tool needs confirmed: true", async () => {
  for (const [name, args] of [
    ["lidarr_set_album_edition", { albumId: 5, releaseId: 52 }],
    ["lidarr_set_album_monitoring", { albumIds: [5], monitored: true }],
    ["lidarr_set_artist_monitoring", { artistId: 20, monitored: true }],
    ["lidarr_grab_release", { albumId: 5, indexerId: 3, guid: "g1" }],
    ["lidarr_manual_import", { ...base, files: [{ path: "/archive/01.mp3", trackIds: [101] }] }],
  ]) assert.equal((await call(name, { ...args, confirmed: false })).isError, true, name);
  assert.equal(writes().length, 0);
});
