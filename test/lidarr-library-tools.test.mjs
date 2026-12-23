import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Lidarr points at a local stub that records every request and answers like
// Lidarr's v1 API for the endpoints the library tools use.
let api;
let requests = [];
let naming;

const trackFiles = [
  { id: 1, artistId: 20, albumId: 5, path: "/media/music/Metallica/Load [1996]/01 - Ain't My Bitch.flac", size: 1000, quality: { quality: { name: "FLAC" } } },
  { id: 2, artistId: 20, albumId: 5, path: "/media/music/Metallica/Load [1996]/02 - 2 X 4.flac", size: 2000, quality: { quality: { name: "FLAC" } } },
  { id: 3, artistId: 20, albumId: 5, path: "/media/music/$RECYCLE.BIN/$R1/01 - Stray.flac", size: 500, quality: { quality: { name: "FLAC" } } },
];

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

before(async () => {
  api = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const url = new URL(req.url, "http://stub");
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
      const p = url.pathname;
      if (p === "/api/v1/artist/20") return reply(res, 200, { id: 20, artistName: "Metallica" });
      if (p === "/api/v1/artist" && req.method === "POST") {
        if (body.artistName === "Limited") return reply(res, 429, { message: "TooManyRequests" });
        if (body.artistName === "Broken") return reply(res, 400, [{ errorMessage: "bad path" }]);
        return reply(res, 201, { id: 500, ...body });
      }
      if (p === "/api/v1/artist") return reply(res, 200, [
        { id: 20, artistName: "Metallica", foreignArtistId: "65f4f0c5-ef9e-490c-aee3-909e7ae6b2ab", genres: ["Thrash Metal", "Metal"] },
        { id: 21, artistName: "No Genre Band", foreignArtistId: "00000000-0000-0000-0000-000000000001", genres: [] },
      ]);
      if (p === "/api/v1/command" && req.method === "POST") return reply(res, 201, { id: 99, name: body.name, status: "queued", body });
      if (p === "/api/v1/command/99") return reply(res, 200, { id: 99, name: "RefreshArtist", status: "completed", message: "Completed" });
      if (p === "/api/v1/trackfile") return reply(res, 200, trackFiles);
      if (p === "/api/v1/filesystem") return reply(res, 200, {
        parent: "/media/music/",
        directories: [{ name: "Album", path: "/media/music/Shinedown/Album/" }, { name: "Amaryllis [2012]", path: "/media/music/Shinedown/Amaryllis [2012]/" }],
        files: [{ name: "folder.jpg", path: "/media/music/Shinedown/folder.jpg", size: 2048 }],
      });
      if (p === "/api/v1/rename") return reply(res, 200, [
        { artistId: 20, albumId: 5, trackFileId: 1, existingPath: "Load [1996]/01 - Ain't My Bitch.flac", newPath: "Album/Load [1996]/01 - Ain't My Bitch.flac" },
        { artistId: 20, albumId: 5, trackFileId: 2, existingPath: "Load [1996]/02 - 2 X 4.flac", newPath: "Album/Load [1996]/02 - 2 X 4.flac" },
      ]);
      if (p === "/api/v1/retag") return reply(res, 200, [
        { artistId: 20, albumId: 905, trackFileId: 7, path: "/media/music/Metallica/Ride the Lightning [1984]/5-01 - Fight Fire.flac", changes: [{ field: "Album", oldValue: "Live at the Lyceum Theatre", newValue: "Ride the Lightning" }, { field: "Disc Number", oldValue: "1", newValue: "5" }] },
        { artistId: 20, albumId: 905, trackFileId: 8, path: "/media/music/Metallica/Ride the Lightning [1984]/5-02 - Ride.flac", changes: [{ field: "Album", oldValue: "Live at the Lyceum Theatre", newValue: "Ride the Lightning" }] },
      ]);
      if (p === "/api/v1/config/metadataProvider") return reply(res, 200, { metadataSource: "", writeAudioTags: "newFiles", scrubAudioTags: false, id: 1 });
      if (p === "/api/v1/config/naming" && req.method === "GET") return reply(res, 200, naming);
      if (p === "/api/v1/config/naming/1" && req.method === "PUT") { naming = body; return reply(res, 202, naming); }
      return reply(res, 404, { message: "not found" });
    });
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
});

after(() => api.close());

beforeEach(() => {
  requests = [];
  naming = {
    id: 1,
    renameTracks: true,
    replaceIllegalCharacters: true,
    colonReplacementFormat: 4,
    standardTrackFormat: "{Album Title} [{Release Year}]/{track:00} - {Track Title}",
    multiDiscTrackFormat: "{Album Title} [{Release Year}]/{medium:0}-{track:00} - {Track Title}",
    artistFolderFormat: "{Artist CleanNameThe}",
  };
});

async function call(name, args, readOnly) {
  const env = { PATH: process.env.PATH, MCP_TRANSPORT: "stdio", LIDARR_URL: `http://127.0.0.1:${api.address().port}`, LIDARR_API_KEY: "test" };
  if (readOnly) env.ARR_READ_ONLY = "true";
  const client = new Client({ name: "lidarr-library-test", version: "1.0.0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "ignore" }));
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = result.content[0].text;
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { isError: result.isError === true, data };
  } finally {
    await client.close();
  }
}

test("lidarr_refresh_artist submits RefreshArtist for that artist", async () => {
  const { isError, data } = await call("lidarr_refresh_artist", { artistId: 20 });
  assert.equal(isError, false);
  assert.equal(data.artist.artistName, "Metallica");
  assert.equal(data.command.id, 99);
  const post = requests.find(r => r.method === "POST");
  assert.deepEqual(post.body, { name: "RefreshArtist", artistId: 20 });
});

test("lidarr_rescan_folders sends folders, or none to scan every root folder", async () => {
  await call("lidarr_rescan_folders", { folders: ["/media/music/Metallica"] });
  assert.deepEqual(requests.find(r => r.method === "POST").body, { name: "RescanFolders", folders: ["/media/music/Metallica"] });
  requests = [];
  await call("lidarr_rescan_folders", {});
  assert.deepEqual(requests.find(r => r.method === "POST").body, { name: "RescanFolders" });
});

test("lidarr_rescan_folders rejects relative paths without calling Lidarr", async () => {
  const { isError } = await call("lidarr_rescan_folders", { folders: ["music/Metallica"] });
  assert.equal(isError, true);
  assert.equal(requests.length, 0);
});

test("lidarr_get_command reads the command status", async () => {
  const { data } = await call("lidarr_get_command", { commandId: 99 });
  assert.equal(data.status, "completed");
});

test("lidarr_get_track_files groups files by folder", async () => {
  const { data } = await call("lidarr_get_track_files", { artistId: 20 });
  assert.equal(data.count, 3);
  assert.deepEqual(data.folders.map(f => [f.path, f.files]), [
    ["/media/music/$RECYCLE.BIN/$R1", 1],
    ["/media/music/Metallica/Load [1996]", 2],
  ]);
  assert.equal(requests[0].query.artistId, "20");
});

test("lidarr_get_track_files needs an artist or album", async () => {
  const { isError } = await call("lidarr_get_track_files", {});
  assert.equal(isError, true);
  assert.equal(requests.length, 0);
});

test("lidarr_browse_folder lists folders and optional files", async () => {
  const { data } = await call("lidarr_browse_folder", { path: "/media/music/Shinedown/", includeFiles: true });
  assert.deepEqual(data.directories, ["Album", "Amaryllis [2012]"]);
  assert.equal(data.files[0].name, "folder.jpg");
  assert.deepEqual(requests[0].query, { path: "/media/music/Shinedown/", includeFiles: "true" });
});

test("lidarr_rename_files needs confirmed: true", async () => {
  const { isError } = await call("lidarr_rename_files", { artistId: 20, confirmed: false });
  assert.equal(isError, true);
  assert.equal(requests.length, 0);
});

test("lidarr_rename_files renames exactly the previewed files", async () => {
  const { data } = await call("lidarr_rename_files", { artistId: 20, confirmed: true });
  assert.equal(data.fileCount, 2);
  const post = requests.find(r => r.method === "POST");
  assert.deepEqual(post.body, { name: "RenameFiles", artistId: 20, files: [1, 2] });
});

test("lidarr_update_naming changes only the given fields", async () => {
  const format = "{Album Type}/{Album Title} [{Release Year}]/{track:00} - {Track Title}";
  const { data } = await call("lidarr_update_naming", { standardTrackFormat: format, confirmed: true });
  assert.equal(data.after.standardTrackFormat, format);
  const put = requests.find(r => r.method === "PUT");
  assert.equal(put.body.standardTrackFormat, format);
  assert.equal(put.body.multiDiscTrackFormat, "{Album Title} [{Release Year}]/{medium:0}-{track:00} - {Track Title}");
  assert.equal(put.body.artistFolderFormat, "{Artist CleanNameThe}");
});

test("lidarr_update_naming needs confirmed: true and at least one field", async () => {
  assert.equal((await call("lidarr_update_naming", { standardTrackFormat: "x", confirmed: false })).isError, true);
  assert.equal((await call("lidarr_update_naming", { confirmed: true })).isError, true);
  assert.equal(requests.filter(r => r.method === "PUT").length, 0);
});

test("ARR_READ_ONLY refuses the new write tools", async () => {
  const { isError } = await call("lidarr_rename_files", { artistId: 20, confirmed: true }, true);
  assert.equal(isError, true);
  assert.equal(requests.length, 0);
});

test("lidarr_get_retag_preview summarises album title changes", async () => {
  const { data } = await call("lidarr_get_retag_preview", { artistId: 20, albumId: 905 });
  assert.equal(data.fileCount, 2);
  assert.deepEqual(data.fieldCounts, { Album: 2, "Disc Number": 1 });
  assert.deepEqual(data.albumTitleChanges, [{ change: "Live at the Lyceum Theatre → Ride the Lightning", files: 2 }]);
  assert.deepEqual(requests[0].query, { artistId: "20", albumId: "905" });
});

test("lidarr_retag_files needs confirmed: true", async () => {
  const { isError } = await call("lidarr_retag_files", { artistId: 20, confirmed: false });
  assert.equal(isError, true);
  assert.equal(requests.length, 0);
});

test("lidarr_retag_files retags exactly the previewed files", async () => {
  const { data } = await call("lidarr_retag_files", { artistId: 20, albumId: 905, confirmed: true });
  assert.equal(data.fileCount, 2);
  assert.deepEqual(requests.find(r => r.method === "POST").body, { name: "RetagFiles", artistId: 20, files: [7, 8] });
});

test("lidarr_get_tagging_settings reads the metadata provider config", async () => {
  const { data } = await call("lidarr_get_tagging_settings", {});
  assert.deepEqual(data, { writeAudioTags: "newFiles", scrubAudioTags: false, metadataSource: "" });
});

test("lidarr_get_artist_genres lists id, name, MusicBrainz ID and genres", async () => {
  const { data } = await call("lidarr_get_artist_genres", {});
  assert.equal(data.count, 2);
  assert.equal(data.withGenres, 1);
  assert.deepEqual(data.artists[0], { id: 20, name: "Metallica", mbid: "65f4f0c5-ef9e-490c-aee3-909e7ae6b2ab", genres: ["Thrash Metal", "Metal"] });
  const only = await call("lidarr_get_artist_genres", { onlyWithGenres: true });
  assert.equal(only.data.count, 1);
});

test("lidarr_add_artists uses the existing folder, skips known artists and never searches by default", async () => {
  const { isError, data } = await call("lidarr_add_artists", {
    qualityProfileId: 2, metadataProfileId: 5, confirmed: true,
    artists: [
      { foreignArtistId: "65F4F0C5-ef9e-490c-aee3-909e7ae6b2ab", artistName: "Metallica", path: "/media/music/Metallica" },
      { foreignArtistId: "ABC", artistName: "The Cars", path: "/media/music/The Cars" },
      { foreignArtistId: "def", artistName: "Broken", path: "/media/music/Broken" },
      { foreignArtistId: "ghi", artistName: "Limited", path: "/media/music/Limited" },
      { foreignArtistId: "jkl", artistName: "After", path: "/media/music/After" },
    ],
  });
  assert.equal(isError, false);
  assert.equal(data.addedCount, 1);
  assert.equal(data.skipped[0].existingId, 20);
  assert.equal(data.failed[0].artistName, "Broken");
  assert.deepEqual(data.remaining, ["Limited", "After"]);
  const post = requests.find(r => r.method === "POST");
  assert.deepEqual(post.body, {
    foreignArtistId: "abc", artistName: "The Cars", qualityProfileId: 2, metadataProfileId: 5, monitored: true, monitorNewItems: "none",
    path: "/media/music/The Cars", tags: [], addOptions: { monitor: "existing", searchForMissingAlbums: false },
  });
});

test("lidarr_add_artists needs confirmation and is hidden in read-only mode", async () => {
  const args = { qualityProfileId: 2, metadataProfileId: 5, artists: [{ foreignArtistId: "abc", artistName: "X", path: "/m/X" }] };
  assert.equal((await call("lidarr_add_artists", { ...args, confirmed: false })).isError, true);
  assert.equal((await call("lidarr_add_artists", { ...args, confirmed: true }, true)).isError, true);
  assert.equal(requests.some(r => r.method === "POST"), false);
});
