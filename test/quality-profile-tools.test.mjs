import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let api, requests, profile, series, movieFile;

before(async () => {
  api = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const url = new URL(req.url, "http://stub");
      const body = raw ? JSON.parse(raw) : undefined;
      const p = url.pathname.replace(/^\/api\/v\d/, "");
      requests.push({ method: req.method, url: url.pathname, path: p, query: Object.fromEntries(url.searchParams), body });
      const send = (d, s = 200) => { res.statusCode = s; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(d)); };
      if (p === "/qualityprofile/5") { if (req.method === "PUT") profile = body; return send(profile); }
      if (p === "/qualityprofile") return send([profile]);
      if (p === "/series/45") { if (req.method === "PUT") series = body; return send(series); }
      if (p === "/wanted/cutoff") return send({ totalRecords: 1, records: [{ id: 7, title: "X", year: 2020, seriesId: 45, seasonNumber: 1, episodeNumber: 2, qualityProfileId: 5,
        series: { title: "Show", qualityProfileId: 5 }, episodeFile: { quality: { quality: { name: "HDTV-720p" } } } }] });
      if (p === "/qualitydefinition") return send([{ id: 1, quality: { id: 19, name: "Bluray-2160p", source: "bluray", resolution: 2160, modifier: "none" } }]);
      if (p === "/moviefile/editor" && req.method === "PUT") { movieFile = { ...movieFile, quality: body.quality }; return send([movieFile], 202); }
      if (p === "/moviefile/70") return send(movieFile);
      if (p === "/movie") return send([{ id: 7, movieFile: { size: 1024, quality: { quality: { name: "HDTV-720p" } } } }]);
      if (p === "/command") return send({ id: 9 }, 201);
      return send({}, 404);
    });
  });
  await new Promise(r => api.listen(0, "127.0.0.1", r));
});
after(() => api.close());
beforeEach(() => {
  requests = [];
  movieFile = { id: 70, movieId: 7, relativePath: "X.mkv", quality: { quality: { id: 0, name: "Unknown" } } };
  profile = { id: 5, name: "4K", upgradeAllowed: false, cutoff: 16, language: { id: 1 }, minUpgradeFormatScore: 1, minFormatScore: 0, cutoffFormatScore: 0, formatItems: [], items: [
    { quality: { id: 22, name: "BR-DISK" }, items: [], allowed: true },
    { quality: { id: 16, name: "HDTV-2160p" }, items: [], allowed: true },
    { id: 1003, name: "WEB 2160p", items: [{ quality: { id: 18, name: "WEBDL-2160p" }, items: [], allowed: true }, { quality: { id: 17, name: "WEBRip-2160p" }, items: [], allowed: true }], allowed: true },
    { quality: { id: 19, name: "Bluray-2160p" }, items: [], allowed: true },
    { quality: { id: 31, name: "Remux-2160p" }, items: [], allowed: false },
  ] };
  series = { id: 45, title: "Show", path: "/tv/Show", qualityProfileId: 1, monitored: true, seasons: [{ seasonNumber: 0, monitored: false }, { seasonNumber: 1, monitored: true }] };
});

async function call(name, args, extra = {}) {
  const env = { PATH: process.env.PATH, MCP_TRANSPORT: "stdio", ...extra };
  for (const s of ["SONARR", "RADARR", "LIDARR"]) { env[`${s}_URL`] = `http://127.0.0.1:${api.address().port}`; env[`${s}_API_KEY`] = "test"; }
  const client = new Client({ name: "t", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], stderr: "ignore", env }));
  try {
    const r = await client.callTool({ name, arguments: args });
    let data = r.content[0].text;
    try { data = JSON.parse(data); } catch {}
    return { isError: r.isError === true, data };
  } finally { await client.close(); }
}
const writes = () => requests.filter(r => r.method !== "GET");

test("upgrades and cutoff change; other fields and order are kept", async () => {
  const original = structuredClone(profile);
  const { data } = await call("radarr_update_quality_profile", { profileId: 5, upgradeAllowed: true, upgradeUntil: "bluray-2160p", disallowQualities: ["BR-DISK"], confirmed: true });
  assert.deepEqual(data.before, { upgradeAllowed: false, upgradeUntil: "HDTV-2160p", allowedQualities: ["BR-DISK", "HDTV-2160p", "WEB 2160p", "Bluray-2160p"] });
  assert.deepEqual(data.after, { upgradeAllowed: true, upgradeUntil: "Bluray-2160p", allowedQualities: ["HDTV-2160p", "WEB 2160p", "Bluray-2160p"] });
  original.upgradeAllowed = true; original.cutoff = 19; original.items[0].allowed = false;
  assert.deepEqual(writes().map(w => w.body), [original]);
});

test("groups work as cutoff and toggle their members", async () => {
  await call("sonarr_update_quality_profile", { profileId: 5, upgradeUntil: "WEB 2160p", confirmed: true });
  assert.equal(profile.cutoff, 1003);
  await call("sonarr_update_quality_profile", { profileId: 5, upgradeUntil: "Bluray-2160p", disallowQualities: ["WEB 2160p"], confirmed: true });
  assert.deepEqual([profile.items[2].allowed, ...profile.items[2].items.map(i => i.allowed)], [false, false, false]);
});

test("lidarr uses API v1", async () => {
  await call("lidarr_update_quality_profile", { profileId: 5, upgradeAllowed: true, confirmed: true });
  assert.equal(writes()[0].url, "/api/v1/qualityprofile/5");
});

test("bad profile changes write nothing", async () => {
  for (const [args, message] of [
    [{ upgradeAllowed: true, confirmed: false }, /confirmed: true/],
    [{ confirmed: true }, /at least one/],
    [{ upgradeUntil: "Nope", confirmed: true }, /not a quality/],
    [{ upgradeUntil: "WEBDL-2160p", confirmed: true }, /use the group name/],
    [{ upgradeUntil: "Remux-2160p", confirmed: true }, /not an allowed quality/],
    [{ disallowQualities: ["HDTV-2160p"], confirmed: true }, /not an allowed quality/],
    [{ allowQualities: ["BR-DISK"], disallowQualities: ["BR-DISK"], confirmed: true }, /same quality/],
  ]) {
    const r = await call("radarr_update_quality_profile", { profileId: 5, ...args });
    assert.equal(r.isError, true);
    assert.match(String(r.data), message);
  }
  assert.equal((await call("radarr_update_quality_profile", { profileId: 5, upgradeAllowed: true, confirmed: true }, { ARR_READ_ONLY: "true" })).isError, true);
  assert.deepEqual(writes(), []);
});

test("profiles list the cutoff by name", async () => {
  assert.equal((await call("radarr_get_quality_profiles", {})).data.profiles[0].upgradeUntil, "HDTV-2160p");
});

test("cutoff unmet lists movies and episodes", async () => {
  assert.equal((await call("radarr_get_cutoff_unmet", {})).data.movies[0].quality, "HDTV-720p");
  const { data } = await call("sonarr_get_cutoff_unmet", { page: 2, pageSize: 10 });
  assert.equal(data.episodes[0].series, "Show");
  assert.deepEqual(requests.at(-1).query, { page: "2", pageSize: "10", monitored: "true", includeSeries: "true", includeEpisodeFile: "true" });
});

test("season search and series update", async () => {
  await call("sonarr_search_season", { seriesId: 45, seasonNumber: 1 });
  assert.deepEqual(writes()[0].body, { name: "SeasonSearch", seriesId: 45, seasonNumber: 1 });
  const { data } = await call("sonarr_update_series", { seriesId: 45, monitored: false, unmonitorSeasons: [1], confirmed: true });
  assert.equal(data.monitored, false);
  assert.deepEqual(writes()[1].body, { ...series, monitored: false, seasons: [{ seasonNumber: 0, monitored: false }, { seasonNumber: 1, monitored: false }] });
  assert.equal((await call("sonarr_update_series", { seriesId: 45, monitorSeasons: [9], confirmed: true })).isError, true);
  assert.equal((await call("sonarr_update_series", { seriesId: 45, monitored: true, confirmed: false })).isError, true);
  assert.equal(writes().length, 2);
});

test("file quality label is corrected and read back", async () => {
  const { data } = await call("radarr_set_file_quality", { movieFileIds: [70], quality: "bluray-2160p", confirmed: true });
  assert.deepEqual(data.files, [{ id: 70, movieId: 7, file: "X.mkv", before: "Unknown", after: "Bluray-2160p" }]);
  assert.deepEqual(writes().map(w => [w.path, w.body]), [["/moviefile/editor", { movieFileIds: [70], quality: {
    quality: { id: 19, name: "Bluray-2160p", source: "bluray", resolution: 2160, modifier: "none" }, revision: { version: 1, real: 0, isRepack: false } } }]]);
  for (const args of [{ movieFileIds: [70], quality: "Nope", confirmed: true }, { movieFileIds: [70], quality: "Bluray-2160p", confirmed: false }]) {
    assert.equal((await call("radarr_set_file_quality", args)).isError, true);
  }
  assert.equal(writes().length, 1);
});
