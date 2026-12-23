#!/usr/bin/env node
/**
 * MCP Server for *arr Media Management Suite
 *
 * Provides tools for managing Sonarr (TV), Radarr (Movies), Lidarr (Music),
 * and Prowlarr (Indexers) through Claude Code.
 *
 * Environment variables:
 * - SONARR_URL, SONARR_API_KEY
 * - RADARR_URL, RADARR_API_KEY
 * - LIDARR_URL, LIDARR_API_KEY
 * - PROWLARR_URL, PROWLARR_API_KEY
 * - ARR_READ_ONLY=true to hide and refuse tools that change state
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  Tool,
  ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import {
  SonarrClient,
  RadarrClient,
  LidarrClient,
  ProwlarrClient,
  ArrService,
  ArrValidationError,
  cutoffName,
  type Episode,
  type Movie,
  type Series,
  LidarrCommand,
  LidarrAlbumRelease,
  Artist,
  LidarrNamingChanges,
} from "./arr-client.js";
import { trashClient, TrashService } from "./trash-client.js";
import {
  createRedactor,
  ToolArgumentError,
  validateServiceUrl,
  validateToolArgs,
} from "./security.js";

// Read from package.json rather than hardcoding, so the version reported to
// clients can never drift from the released version. package.json sits at the
// package root in every distribution: npm always ships it, and the Dockerfile
// copies it alongside dist/.
function readServerVersion(): string {
  try {
    const pkgUrl = new URL("../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(pkgUrl, "utf8")) as { version?: string };
    if (pkg.version) return pkg.version;
    console.error("[mcp-arr] package.json has no version field");
  } catch (error) {
    console.error(
      `[mcp-arr] could not read version from package.json: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  return "0.0.0-unknown";
}

// Copied verbatim from @modelcontextprotocol/sdk@1.32.2
// dist/esm/server/mcp.js, where it is module-private and unexported. The
// tool-call handlers below walk the arguments array themselves, so the same
// bound is applied here before that walk. The early exit is part of the copy.
function toolInputElementCount(value: unknown, max: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== "object") continue;
    if (Array.isArray(node)) {
      for (const child of node) {
        if (++count > max) return count;
        if (child !== null && typeof child === "object") stack.push(child);
      }
    } else {
      for (const key in node) {
        if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
        if (++count > max) return count;
        const child = (node as Record<string, unknown>)[key];
        if (child !== null && typeof child === "object") stack.push(child);
      }
    }
  }
  return count;
}

// Largest schema-bounded array (1000) + widest tool envelope (7 keys) + 1,
// so every call the schemas advertise is accepted by this bound.
const MAX_TOOL_INPUT_ELEMENTS = 1008;

const SERVER_VERSION = readServerVersion();
const TRANSPORT_MODE = (process.env.MCP_TRANSPORT || "stdio").toLowerCase();
const HTTP_HOST = process.env.HOST || "127.0.0.1";
const HTTP_PORT = Number(process.env.PORT || "3000");
const HTTP_PATH = process.env.MCP_PATH || "/mcp";
// ARR_READ_ONLY=true hides and refuses every tool that changes state.
const READ_ONLY_MODE = /^(true|1)$/i.test(process.env.ARR_READ_ONLY ?? "");

// Configuration from environment
interface ServiceConfig {
  name: ArrService;
  displayName: string;
  url?: string;
  apiKey?: string;
}

const services: ServiceConfig[] = [
  { name: 'sonarr', displayName: 'Sonarr (TV)', url: process.env.SONARR_URL, apiKey: process.env.SONARR_API_KEY },
  { name: 'radarr', displayName: 'Radarr (Movies)', url: process.env.RADARR_URL, apiKey: process.env.RADARR_API_KEY },
  { name: 'lidarr', displayName: 'Lidarr (Music)', url: process.env.LIDARR_URL, apiKey: process.env.LIDARR_API_KEY },
  { name: 'prowlarr', displayName: 'Prowlarr (Indexers)', url: process.env.PROWLARR_URL, apiKey: process.env.PROWLARR_API_KEY },
];

// Check which services are configured
const configuredServices = services.filter(s => s.url && s.apiKey);

// Stop on a malformed service URL before any request can echo it with a key.
for (const service of configuredServices) {
  try {
    validateServiceUrl(`${service.name.toUpperCase()}_URL`, service.url!);
  } catch (error) {
    console.error(`[mcp-arr] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

// Removes configured API keys from error text returned to clients.
const redact = createRedactor(configuredServices.map(s => s.apiKey));

function errorText(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

// Initialize clients for configured services
const clients: {
  sonarr?: SonarrClient;
  radarr?: RadarrClient;
  lidarr?: LidarrClient;
  prowlarr?: ProwlarrClient;
} = {};

for (const service of configuredServices) {
  const config = { url: service.url!, apiKey: service.apiKey! };
  switch (service.name) {
    case 'sonarr':
      clients.sonarr = new SonarrClient(config);
      break;
    case 'radarr':
      clients.radarr = new RadarrClient(config);
      break;
    case 'lidarr':
      clients.lidarr = new LidarrClient(config);
      break;
    case 'prowlarr':
      clients.prowlarr = new ProwlarrClient(config);
      break;
  }
}

// Tool annotations (MCP ToolAnnotations hints). Every tool declares one of
// these so clients can tell lookups apart from tools that change state, e.g.
// to auto-approve read-only calls. All tools talk to the *arr services or
// TRaSH Guides, so openWorldHint is always true.
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
// Queues an indexer search command; may grab and download releases.
const TRIGGERS_SEARCH: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
// Each metadata refresh or indexer test submits a new command.
const TRIGGERS_REFRESH: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
// Adds new media to the library (optionally starting a search).
const ADDS_MEDIA: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
// Overwrites existing settings on a library item.
const OVERWRITES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
// Removes an item (and optionally blocklists the release).
const DELETES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

// Build tools based on configured services
const TOOLS: Tool[] = [
  // General tool available for all
  {
    name: "arr_status",
    annotations: READ_ONLY,
    description: configuredServices.length > 0
      ? `Get status of all configured *arr services. Currently configured: ${configuredServices.map(s => s.displayName).join(', ')}`
      : "Get status of all supported *arr services. No local *arr services are currently configured, but TRaSH reference tools remain available.",
    inputSchema: {
      type: "object" as const,
      properties: {},
      required: [],
    },
  },
  {
    name: "search",
    annotations: READ_ONLY,
    description: "Search across configured *arr libraries plus TRaSH Guides reference profiles. This is the primary discovery tool for remote MCP clients such as ChatGPT.",
    inputSchema: {
      type: "object" as const,
      properties: {
        query: {
          type: "string",
          description: "Natural-language search query",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "fetch",
    annotations: READ_ONLY,
    description: "Fetch a specific item returned by search. Accepts an opaque item id from the search tool.",
    inputSchema: {
      type: "object" as const,
      properties: {
        id: {
          type: "string",
          description: "Opaque result id returned by search",
        },
      },
      required: ["id"],
    },
  },
];

// Configuration review tools for each service
// These are added dynamically based on configured services

// Helper function to create config tools for a service
function addConfigTools(serviceName: string, displayName: string) {
  TOOLS.push(
    {
      name: `${serviceName}_get_quality_profiles`,
      annotations: READ_ONLY,
      description: `Get detailed quality profiles from ${displayName}. Shows allowed qualities, upgrade settings, and custom format scores.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_update_quality_profile`,
      annotations: OVERWRITES,
      description: `Change a quality profile in ${displayName}: turn upgrades on or off, set Upgrade Until (the cutoff), allow or disallow qualities. Only the fields given change; returns before and after. Affects everything already using the profile, so upgrades can use much more disk space. Requires confirmed: true.`,
      inputSchema: {
        type: "object" as const,
        properties: {
          profileId: { type: "integer", minimum: 1, description: `Profile ID from ${serviceName}_get_quality_profiles` },
          upgradeAllowed: { type: "boolean", description: "Upgrades Allowed" },
          upgradeUntil: { type: "string", description: "Quality or group name to stop upgrading at, e.g. Bluray-1080p. Must be allowed in the profile" },
          allowQualities: { type: "array", maxItems: 100, items: { type: "string" }, description: "Quality or group names to tick" },
          disallowQualities: { type: "array", maxItems: 100, items: { type: "string" }, description: "Quality or group names to untick" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["profileId", "confirmed"],
      },
    },
    {
      name: `${serviceName}_get_health`,
      annotations: READ_ONLY,
      description: `Get health check warnings and issues from ${displayName}. Shows any problems detected by the application.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_get_root_folders`,
      annotations: READ_ONLY,
      description: `Get root folders and storage info from ${displayName}. Shows paths, free space, and unmapped folders.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_get_download_clients`,
      annotations: READ_ONLY,
      description: `Get download client configurations from ${displayName}. Shows configured clients and their settings.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_get_naming`,
      annotations: READ_ONLY,
      description: `Get file naming configuration from ${displayName}. Shows naming patterns for files and folders.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_get_tags`,
      annotations: READ_ONLY,
      description: `Get all tags defined in ${displayName}. Tags can be used to organize and filter content.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: `${serviceName}_review_setup`,
      annotations: READ_ONLY,
      description: `Get comprehensive configuration review for ${displayName}. Returns all settings for analysis: quality profiles, download clients, naming, storage, indexers, health warnings, and more. Use this to analyze the setup and suggest improvements.`,
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    }
  );
}

// Add config tools for each configured service (except Prowlarr which has different config)
if (clients.sonarr) addConfigTools('sonarr', 'Sonarr (TV)');
if (clients.radarr) addConfigTools('radarr', 'Radarr (Movies)');
if (clients.lidarr) addConfigTools('lidarr', 'Lidarr (Music)');

if (clients.sonarr) {
  TOOLS.push({
    name: "sonarr_get_episode_files",
    annotations: READ_ONLY,
    description: "Get paginated Sonarr episode-file metadata. fields=summary (default) gives compact codec and size data; fields=full returns all available MediaInfo. Read-only.",
    inputSchema: {
      type: "object" as const,
      properties: {
        seriesId: { type: "integer", minimum: 1, description: "Sonarr series ID" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum records (default 25, max 100)" },
        offset: { type: "integer", minimum: 0, description: "Records to skip (default 0)" },
        fields: { type: "string", enum: ["summary", "full"], description: "Response detail (default summary)" },
      },
      required: ["seriesId"],
    },
  });
}

if (clients.radarr) {
  TOOLS.push({
    name: "radarr_get_movie_files",
    annotations: READ_ONLY,
    description: "Get paginated Radarr movie file sizes and MediaInfo. fields=summary (default) returns compact metadata; fields=full includes scene names and all available MediaInfo.",
    inputSchema: {
      type: "object" as const,
      properties: {
        movieId: { type: "integer", minimum: 1, description: "Radarr movie ID" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum records (default 25, max 100)" },
        offset: { type: "integer", minimum: 0, description: "Records to skip (default 0)" },
        fields: { type: "string", enum: ["summary", "full"] },
      },
      required: ["movieId"],
    },
  });
}

if (clients.sonarr) {
  TOOLS.push({
    name: "sonarr_get_episode_releases",
    annotations: READ_ONLY,
    description: "Read-only interactive Sonarr indexer search for alternative releases of an episode; does not grab or download. Returns compact release details and rejection reasons.",
    inputSchema: {
      type: "object" as const,
      properties: {
        episodeId: { type: "integer", minimum: 1, description: "Sonarr episode ID (not episode-file ID)" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum results (default 25, max 100)" },
        offset: { type: "integer", minimum: 0, description: "Results to skip (default 0)" },
      },
      required: ["episodeId"],
    },
  });
}

if (clients.radarr) {
  TOOLS.push({
    name: "radarr_get_movie_releases",
    annotations: READ_ONLY,
    description: "Read-only interactive Radarr indexer search for movie releases; does not grab or download. Returns release details and rejection reasons.",
    inputSchema: {
      type: "object" as const,
      properties: {
        movieId: { type: "integer", minimum: 1, description: "Radarr movie ID" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "Maximum results (default 25, max 100)" },
        offset: { type: "integer", minimum: 0, description: "Results to skip (default 0)" },
      },
      required: ["movieId"],
    },
  });
}

if (clients.sonarr) {
  TOOLS.push({
    name: "sonarr_grab_release",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "Manually grab one specifically approved Sonarr release, with exact acknowledgement required to override cutoff/not-an-upgrade rejections. Causes a download; call only after user explicitly approves the exact release. Revalidates release against current interactive search.",
    inputSchema: {
      type: "object" as const,
      properties: {
        episodeId: { type: "integer", minimum: 1, description: "Sonarr episode ID" },
        indexerId: { type: "integer", minimum: 1, description: "Indexer ID returned by sonarr_get_episode_releases" },
        guid: { type: "string", description: "Exact release GUID returned by sonarr_get_episode_releases" },
        acknowledgedRejections: { type: "array", items: { type: "string" }, description: "Exact current cutoff/not-an-upgrade reasons explicitly approved for override" },
        confirmed: { type: "boolean", description: "True only after the user approves grabbing this exact release" },
      },
      required: ["episodeId", "indexerId", "guid", "confirmed"],
    },
  });
}

if (clients.radarr) {
  TOOLS.push({
    name: "radarr_grab_release",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: "Manually grab one specifically approved Radarr release, with exact acknowledgement required to override cutoff/not-an-upgrade rejections. Causes a download; call only after user explicitly approves the exact release. Revalidates release against current interactive search.",
    inputSchema: {
      type: "object" as const,
      properties: {
        movieId: { type: "integer", minimum: 1, description: "Radarr movie ID" },
        indexerId: { type: "integer", minimum: 1, description: "Indexer ID returned by radarr_get_movie_releases" },
        guid: { type: "string", description: "Exact release GUID returned by radarr_get_movie_releases" },
        acknowledgedRejections: { type: "array", items: { type: "string" }, description: "Exact current cutoff/not-an-upgrade reasons explicitly approved for override" },
        confirmed: { type: "boolean", description: "True only after the user approves grabbing this exact release" },
      },
      required: ["movieId", "indexerId", "guid", "confirmed"],
    },
  });
}

if (clients.radarr) {
  TOOLS.push(
    {
      name: "radarr_get_manual_import_candidates",
      annotations: READ_ONLY,
      description: "Inspect a completed download folder or downloadId for manual import. Returns exact paths, sizes, parsed movie/quality/languages and rejection reasons. Does not import. Review edition and media quality separately.",
      inputSchema: {
        type: "object",
        properties: { folder: { type: "string" }, downloadId: { type: "string" } },
        anyOf: [{ required: ["folder"] }, { required: ["downloadId"] }],
      },
    },
    {
      name: "radarr_manual_import",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Submit selected inspected files to Radarr ManualImport. May replace existing library files. Requires confirmed=true, exact paths/movie IDs/sizes, and exact acknowledged preference rejection reasons. Re-scans before submission. Substantive quality/language/edition problems are refused. Returns a command, not proof of import; check command and movie files before retrying. Copy preserves the source; move can remove it; auto follows Radarr download-client rules.",
      inputSchema: {
        type: "object",
        properties: {
          folder: { type: "string" },
          downloadId: { type: "string" },
          confirmed: { type: "boolean" },
          importMode: { type: "string", enum: ["auto", "copy", "move"] },
          files: {
            type: "array", minItems: 1, maxItems: 25,
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                movieId: { type: "integer", minimum: 1 },
                expectedSizeBytes: { type: "integer", minimum: 1 },
                acknowledgedRejections: { type: "array", items: { type: "string" } },
              },
              required: ["path", "movieId", "expectedSizeBytes"],
            },
          },
        },
        required: ["files", "importMode", "confirmed"],
        anyOf: [{ required: ["folder"] }, { required: ["downloadId"] }],
      },
    },
    {
      name: "radarr_get_command",
      annotations: READ_ONLY,
      description: "Read Radarr command status by ID, including manual-import completion or failure. Verify actual movie files after completion.",
      inputSchema: {
        type: "object",
        properties: { commandId: { type: "integer", minimum: 1 } },
        required: ["commandId"],
      },
    },
  );
}

// Sonarr tools
if (clients.sonarr) {
  TOOLS.push(
    {
      name: "sonarr_get_series",
      annotations: READ_ONLY,
      description: "Get TV series from Sonarr library with optional pagination, title filtering and sorting. Defaults to limit=25 to avoid very large responses. Use offset to fetch additional pages. Optional sortBy (dateAdded or sizeOnDisk) is applied before pagination.",
      inputSchema: {
        type: "object" as const,
        properties: {
          sortBy: {
            type: "string",
            enum: ["dateAdded", "sizeOnDisk"],
            description: "Optional sort applied before pagination. Omit to keep the library order.",
          },
          sortDir: {
            type: "string",
            enum: ["asc", "desc"],
            description: "Sort direction (default: asc for dateAdded, desc for sizeOnDisk). Requires sortBy.",
          },
          limit: {
            type: "integer",
            minimum: 0,
            description: "Maximum number of series to return (default: 25, max: 100)",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Number of series to skip before returning results (default: 0)",
          },
          search: {
            type: "string",
            description: "Optional case-insensitive title filter",
          },
        },
        required: [],
      },
    },
    {
      name: "sonarr_search",
      annotations: READ_ONLY,
      description: "Search for TV series by name. Returns results with tvdbId needed for sonarr_add_series.",
      inputSchema: {
        type: "object" as const,
        properties: {
          term: {
            type: "string",
            description: "Search term (show name)",
          },
        },
        required: ["term"],
      },
    },
    {
      name: "sonarr_get_queue",
      annotations: READ_ONLY,
      description: "Get Sonarr download queue. Supports pagination with limit and offset.",
      inputSchema: {
        type: "object" as const,
        properties: {
          limit: {
            type: "integer",
            minimum: 0,
            description: "Maximum number of queue items to return (default: 25, max: 100)",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Number of queue items to skip before returning results (default: 0)",
          },
        },
        required: [],
      },
    },
    {
      name: "sonarr_get_calendar",
      annotations: READ_ONLY,
      description: "Get upcoming TV episodes from Sonarr",
      inputSchema: {
        type: "object" as const,
        properties: {
          days: {
            type: "number",
            description: "Number of days to look ahead (default: 7)",
          },
        },
        required: [],
      },
    },
    {
      name: "sonarr_get_episodes",
      annotations: READ_ONLY,
      description: "Get episodes for a TV series. Shows which episodes are available and which are missing.",
      inputSchema: {
        type: "object" as const,
        properties: {
          seriesId: {
            type: "integer",
            minimum: 1,
            description: "Series ID to get episodes for",
          },
          seasonNumber: {
            type: "integer",
            minimum: 0,
            description: "Optional: filter to a specific season",
          },
        },
        required: ["seriesId"],
      },
    },
    {
      name: "sonarr_search_missing",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search for all missing episodes in a series",
      inputSchema: {
        type: "object" as const,
        properties: {
          seriesId: {
            type: "integer",
            minimum: 1,
            description: "Series ID to search for missing episodes",
          },
        },
        required: ["seriesId"],
      },
    },
    {
      name: "sonarr_get_cutoff_unmet",
      annotations: READ_ONLY,
      description: "List monitored episodes whose file is below the profile's Upgrade Until quality (Wanted > Cutoff Unmet). Pass IDs to sonarr_search_episode to search for upgrades.",
      inputSchema: {
        type: "object" as const,
        properties: {
          page: { type: "integer", minimum: 1, description: "Page number (default 1)" },
          pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Records per page (default 25, max 100)" },
        },
        required: [],
      },
    },
    {
      name: "sonarr_search_season",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger an automatic search for one season, which can find season packs that episode searches miss. May download releases.",
      inputSchema: {
        type: "object" as const,
        properties: {
          seriesId: { type: "integer", minimum: 1, description: "Series ID" },
          seasonNumber: { type: "integer", minimum: 0, description: "Season number (0 = specials)" },
        },
        required: ["seriesId", "seasonNumber"],
      },
    },
    {
      name: "sonarr_update_series",
      annotations: OVERWRITES,
      description: "Change a series' quality profile, monitored flag and/or the monitored flag of single seasons. Changing a season also changes its episodes. Files are not touched and no search starts. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          seriesId: { type: "integer", minimum: 1, description: "Series ID" },
          qualityProfileId: { type: "integer", minimum: 1, description: "Profile ID from sonarr_get_quality_profiles" },
          monitored: { type: "boolean", description: "Monitor the series" },
          monitorSeasons: { type: "array", maxItems: 200, items: { type: "integer", minimum: 0 }, description: "Season numbers to monitor" },
          unmonitorSeasons: { type: "array", maxItems: 200, items: { type: "integer", minimum: 0 }, description: "Season numbers to unmonitor" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["seriesId", "confirmed"],
      },
    },
    {
      name: "sonarr_search_episode",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search for specific episode(s)",
      inputSchema: {
        type: "object" as const,
        properties: {
          episodeIds: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Episode ID(s) to search for",
          },
        },
        required: ["episodeIds"],
      },
    },
    {
      name: "sonarr_refresh_series",
      annotations: TRIGGERS_REFRESH,
      description: "Trigger a metadata refresh for a specific series in Sonarr",
      inputSchema: {
        type: "object" as const,
        properties: {
          seriesId: {
            type: "integer",
            minimum: 1,
            description: "Series ID to refresh",
          },
        },
        required: ["seriesId"],
      },
    },
    {
      name: "sonarr_add_series",
      annotations: ADDS_MEDIA,
      description: "Add a TV series to Sonarr. Use sonarr_search first to find the tvdbId, and sonarr_get_root_folders / sonarr_get_quality_profiles to get valid values for rootFolderPath and qualityProfileId. Use sonarr_get_tags to get valid tag IDs.",
      inputSchema: {
        type: "object" as const,
        properties: {
          tvdbId: {
            type: "integer",
            minimum: 1,
            description: "TVDB ID from sonarr_search results",
          },
          title: {
            type: "string",
            description: "Series title",
          },
          qualityProfileId: {
            type: "integer",
            minimum: 1,
            description: "Quality profile ID from sonarr_get_quality_profiles",
          },
          rootFolderPath: {
            type: "string",
            description: "Root folder path from sonarr_get_root_folders",
          },
          monitored: {
            type: "boolean",
            description: "Whether to monitor the series (default: true)",
          },
          seasonFolder: {
            type: "boolean",
            description: "Whether to use season folders (default: true)",
          },
          tags: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Array of tag IDs from sonarr_get_tags (optional)",
          },
        },
        required: ["tvdbId", "title", "qualityProfileId", "rootFolderPath"],
      },
    },
  );
}

// Radarr tools
if (clients.radarr) {
  TOOLS.push(
    {
      name: "radarr_get_movies",
      annotations: READ_ONLY,
      description: "Get movies from Radarr library with optional pagination, title filtering and sorting. Defaults to limit=25 to avoid very large responses. Use offset to fetch additional pages. Optional sortBy (dateAdded or sizeOnDisk) is applied before pagination.",
      inputSchema: {
        type: "object" as const,
        properties: {
          sortBy: {
            type: "string",
            enum: ["dateAdded", "sizeOnDisk"],
            description: "Optional sort applied before pagination. Omit to keep the library order.",
          },
          sortDir: {
            type: "string",
            enum: ["asc", "desc"],
            description: "Sort direction (default: asc for dateAdded, desc for sizeOnDisk). Requires sortBy.",
          },
          limit: {
            type: "integer",
            minimum: 0,
            description: "Maximum number of movies to return (default: 25, max: 100)",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Number of movies to skip before returning results (default: 0)",
          },
          search: {
            type: "string",
            description: "Optional case-insensitive title filter",
          },
        },
        required: [],
      },
    },
    {
      name: "radarr_search",
      annotations: READ_ONLY,
      description: "Search for movies by name. Returns results with tmdbId needed for radarr_add_movie.",
      inputSchema: {
        type: "object" as const,
        properties: {
          term: {
            type: "string",
            description: "Search term (movie name)",
          },
        },
        required: ["term"],
      },
    },
    {
      name: "radarr_get_queue",
      annotations: READ_ONLY,
      description: "Get Radarr download queue. Supports pagination with limit and offset.",
      inputSchema: {
        type: "object" as const,
        properties: {
          limit: {
            type: "integer",
            minimum: 0,
            description: "Maximum number of queue items to return (default: 25, max: 100)",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Number of queue items to skip before returning results (default: 0)",
          },
        },
        required: [],
      },
    },
    {
      name: "radarr_get_calendar",
      annotations: READ_ONLY,
      description: "Get upcoming movie releases from Radarr",
      inputSchema: {
        type: "object" as const,
        properties: {
          days: {
            type: "number",
            description: "Number of days to look ahead (default: 30)",
          },
        },
        required: [],
      },
    },
    {
      name: "radarr_search_movie",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search to download a movie that's already in your library",
      inputSchema: {
        type: "object" as const,
        properties: {
          movieId: {
            type: "integer",
            minimum: 1,
            description: "Movie ID to search for",
          },
        },
        required: ["movieId"],
      },
    },
    {
      name: "radarr_refresh_movie",
      annotations: TRIGGERS_REFRESH,
      description: "Trigger a metadata refresh for a specific movie in Radarr",
      inputSchema: {
        type: "object" as const,
        properties: {
          movieId: {
            type: "integer",
            minimum: 1,
            description: "Movie ID to refresh",
          },
        },
        required: ["movieId"],
      },
    },
    {
      name: "radarr_add_movie",
      annotations: ADDS_MEDIA,
      description: "Add a movie to Radarr. Use radarr_search first to find the tmdbId, and radarr_get_root_folders / radarr_get_quality_profiles to get valid values. Use radarr_get_tags to get valid tag IDs.",
      inputSchema: {
        type: "object" as const,
        properties: {
          tmdbId: {
            type: "integer",
            minimum: 1,
            description: "TMDB ID from radarr_search results",
          },
          title: {
            type: "string",
            description: "Movie title",
          },
          qualityProfileId: {
            type: "integer",
            minimum: 1,
            description: "Quality profile ID from radarr_get_quality_profiles",
          },
          rootFolderPath: {
            type: "string",
            description: "Root folder path from radarr_get_root_folders",
          },
          monitored: {
            type: "boolean",
            description: "Whether to monitor the movie (default: true)",
          },
          minimumAvailability: {
            type: "string",
            enum: ["announced", "inCinemas", "released", "tba"],
            description: "When to consider the movie available (default: announced)",
          },
          tags: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Array of tag IDs from radarr_get_tags (optional)",
          },
        },
        required: ["tmdbId", "title", "qualityProfileId", "rootFolderPath"],
      },
    },
    {
      name: "radarr_get_cutoff_unmet",
      annotations: READ_ONLY,
      description: "List monitored movies whose file is below the profile's Upgrade Until quality (Wanted > Cutoff Unmet). Pass IDs to radarr_search_movies to search for upgrades.",
      inputSchema: {
        type: "object" as const,
        properties: {
          page: { type: "integer", minimum: 1, description: "Page number (default 1)" },
          pageSize: { type: "integer", minimum: 1, maximum: 100, description: "Records per page (default 25, max 100)" },
        },
        required: [],
      },
    },
    {
      name: "radarr_set_file_quality",
      annotations: OVERWRITES,
      description: "Correct the quality label of movie files, e.g. files shown as Unknown. Only Radarr's label changes; the files are not renamed or replaced. The label decides whether Radarr looks for upgrades, so check resolution and source first (radarr_get_movie_files). Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          movieFileIds: { type: "array", minItems: 1, maxItems: 100, items: { type: "integer", minimum: 1 }, description: "File IDs (not movie IDs) from radarr_get_movie_files; all get the same quality" },
          quality: { type: "string", description: "Quality name, e.g. Bluray-2160p or Remux-2160p" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["movieFileIds", "quality", "confirmed"],
      },
    },
    {
      name: "radarr_update_movie",
      annotations: OVERWRITES,
      description: "Update a movie in Radarr. Can change qualityProfileId, monitored status, minimumAvailability, tags, and path. Fetches the full movie object, applies your changes, and PUTs it back.",
      inputSchema: {
        type: "object" as const,
        properties: {
          movieId: {
            type: "integer",
            minimum: 1,
            description: "Movie ID to update",
          },
          qualityProfileId: {
            type: "integer",
            minimum: 1,
            description: "New quality profile ID (from radarr_get_quality_profiles)",
          },
          monitored: {
            type: "boolean",
            description: "Whether to monitor the movie",
          },
          minimumAvailability: {
            type: "string",
            enum: ["announced", "inCinemas", "released", "tba"],
            description: "When to consider the movie available",
          },
          tags: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Replace all tags with this list of tag IDs",
          },
          path: {
            type: "string",
            description: "New file path for the movie",
          },
        },
        required: ["movieId"],
      },
    },
    {
      name: "radarr_delete_queue_item",
      annotations: DELETES,
      description: "Remove an item from the Radarr download queue. Use radarr_get_queue to find queue item IDs. Can optionally blocklist the release to prevent re-grabbing.",
      inputSchema: {
        type: "object" as const,
        properties: {
          queueId: {
            type: "integer",
            minimum: 1,
            description: "Queue item ID (from radarr_get_queue)",
          },
          removeFromClient: {
            type: "boolean",
            description: "Also remove from download client (default: true)",
          },
          blocklist: {
            type: "boolean",
            description: "Add release to blocklist to prevent re-grabbing (default: false)",
          },
        },
        required: ["queueId"],
      },
    },
    {
      name: "radarr_search_movies",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search for multiple movies at once. Accepts an array of movie IDs. Use this for bulk upgrade requests instead of calling radarr_search_movie one at a time.",
      inputSchema: {
        type: "object" as const,
        properties: {
          movieIds: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Array of movie IDs to search for",
          },
        },
        required: ["movieIds"],
      },
    },
  );
}

// Lidarr tools
if (clients.lidarr) {
  TOOLS.push(
    {
      name: "lidarr_get_artists",
      annotations: READ_ONLY,
      description: "Get all artists in Lidarr library",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: "lidarr_search",
      annotations: READ_ONLY,
      description: "Search for artists by name. Returns results with foreignArtistId needed for lidarr_add_artist.",
      inputSchema: {
        type: "object" as const,
        properties: {
          term: {
            type: "string",
            description: "Search term (artist name)",
          },
        },
        required: ["term"],
      },
    },
    {
      name: "lidarr_get_queue",
      annotations: READ_ONLY,
      description: "Get Lidarr download queue. Supports pagination with limit and offset.",
      inputSchema: {
        type: "object" as const,
        properties: {
          limit: {
            type: "integer",
            minimum: 0,
            description: "Maximum number of queue items to return (default: 25, max: 100)",
          },
          offset: {
            type: "integer",
            minimum: 0,
            description: "Number of queue items to skip before returning results (default: 0)",
          },
        },
        required: [],
      },
    },
    {
      name: "lidarr_get_albums",
      annotations: READ_ONLY,
      description: "Get albums for an artist in Lidarr. Shows which albums are available and which are missing.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: {
            type: "integer",
            minimum: 1,
            description: "Artist ID to get albums for",
          },
        },
        required: ["artistId"],
      },
    },
    {
      name: "lidarr_search_album",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search for a specific album to download",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: {
            type: "integer",
            minimum: 1,
            description: "Album ID to search for",
          },
        },
        required: ["albumId"],
      },
    },
    {
      name: "lidarr_search_missing",
      annotations: TRIGGERS_SEARCH,
      description: "Trigger a search for all missing albums for an artist",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: {
            type: "integer",
            minimum: 1,
            description: "Artist ID to search missing albums for",
          },
        },
        required: ["artistId"],
      },
    },
    {
      name: "lidarr_get_calendar",
      annotations: READ_ONLY,
      description: "Get upcoming album releases from Lidarr",
      inputSchema: {
        type: "object" as const,
        properties: {
          days: {
            type: "number",
            description: "Number of days to look ahead (default: 30)",
          },
        },
        required: [],
      },
    },
    {
      name: "lidarr_add_artist",
      annotations: ADDS_MEDIA,
      description: "Add an artist to Lidarr. Use lidarr_search first to find the foreignArtistId, and lidarr_get_root_folders / lidarr_get_quality_profiles / lidarr_get_metadata_profiles to get valid values. Use lidarr_get_tags to get valid tag IDs.",
      inputSchema: {
        type: "object" as const,
        properties: {
          foreignArtistId: {
            type: "string",
            description: "Foreign artist ID (MusicBrainz ID) from lidarr_search results",
          },
          artistName: {
            type: "string",
            description: "Artist name",
          },
          qualityProfileId: {
            type: "integer",
            minimum: 1,
            description: "Quality profile ID from lidarr_get_quality_profiles",
          },
          metadataProfileId: {
            type: "integer",
            minimum: 1,
            description: "Metadata profile ID from lidarr_get_metadata_profiles",
          },
          rootFolderPath: {
            type: "string",
            description: "Root folder path from lidarr_get_root_folders",
          },
          monitored: {
            type: "boolean",
            description: "Whether to monitor the artist (default: true)",
          },
          tags: {
            type: "array",
            maxItems: 1000,
            items: { type: "integer", minimum: 1 },
            description: "Array of tag IDs from lidarr_get_tags (optional)",
          },
        },
        required: ["foreignArtistId", "artistName", "qualityProfileId", "metadataProfileId", "rootFolderPath"],
      },
    },
    {
      name: "lidarr_add_artists",
      annotations: ADDS_MEDIA,
      description: "Add several artists that already have a folder on disk, each at its exact existing path (no folder renaming). By default monitors only albums with files, doesn't monitor new releases and doesn't search. Adds one at a time; artists already in Lidarr are skipped, and it stops early on a rate limit (429) or after 40 seconds and lists what remains. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artists: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              properties: {
                foreignArtistId: { type: "string", description: "MusicBrainz artist ID" },
                artistName: { type: "string" },
                path: { type: "string", description: "Existing artist folder as Lidarr sees it, e.g. /media/media/music/The Cars" },
              },
              required: ["foreignArtistId", "artistName", "path"],
            },
          },
          qualityProfileId: { type: "integer", minimum: 1 },
          metadataProfileId: { type: "integer", minimum: 1 },
          monitored: { type: "boolean", description: "Monitor the artists (default true)" },
          monitorAlbums: { type: "string", enum: ["existing", "none", "all", "missing", "future"], description: "Which albums to monitor (default existing = albums with files)" },
          monitorNewItems: { type: "string", enum: ["all", "none", "new"], description: "Monitor newly listed albums (default none)" },
          searchForMissingAlbums: { type: "boolean", description: "Search for missing monitored albums after adding, which can start downloads (default false)" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved adding these artists" },
        },
        required: ["artists", "qualityProfileId", "metadataProfileId", "confirmed"],
      },
    },
    {
      name: "lidarr_get_metadata_profiles",
      annotations: READ_ONLY,
      description: "Get available metadata profiles for Lidarr. Use this to find valid metadataProfileId values when adding an artist.",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: "lidarr_refresh_artist",
      annotations: TRIGGERS_REFRESH,
      description: "Refresh an artist in Lidarr: reload metadata from MusicBrainz and rescan the artist folder. Returns a command ID; check it with lidarr_get_command.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1, description: "Artist ID from lidarr_get_artists" },
        },
        required: ["artistId"],
      },
    },
    {
      name: "lidarr_rescan_folders",
      annotations: TRIGGERS_REFRESH,
      description: "Rescan folders for new, changed or missing files. Without folders, scans every root folder (slow on large libraries). Paths are as Lidarr sees them inside its container. Returns a command ID; check it with lidarr_get_command.",
      inputSchema: {
        type: "object" as const,
        properties: {
          folders: { type: "array", items: { type: "string" }, description: "Absolute folder paths to scan (optional)" },
        },
        required: [],
      },
    },
    {
      name: "lidarr_get_command",
      annotations: READ_ONLY,
      description: "Read a Lidarr command's status by ID (queued, started, completed, failed), e.g. after lidarr_refresh_artist, lidarr_rescan_folders or lidarr_rename_files.",
      inputSchema: {
        type: "object" as const,
        properties: { commandId: { type: "integer", minimum: 1 } },
        required: ["commandId"],
      },
    },
    {
      name: "lidarr_get_track_files",
      annotations: READ_ONLY,
      description: "List the track files Lidarr has on disk for an artist or an album: path, size, quality. Also returns the folders they sit in, which shows stray locations and leftovers after renames.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1, description: "Artist ID (use this or albumId)" },
          albumId: { type: "integer", minimum: 1, description: "Album ID (use this or artistId)" },
          limit: { type: "integer", minimum: 1, maximum: 2000, description: "Max files to list (default 200); folder summary always covers all files" },
        },
        required: [],
      },
    },
    {
      name: "lidarr_browse_folder",
      annotations: READ_ONLY,
      description: "List a folder's subfolders (and optionally files) as Lidarr sees it, inside its container (e.g. /media/media/music/Metallica). Useful for finding folders Lidarr doesn't track or leftover folders.",
      inputSchema: {
        type: "object" as const,
        properties: {
          path: { type: "string", description: "Absolute path inside the Lidarr container" },
          includeFiles: { type: "boolean", description: "Also list files (default false)" },
        },
        required: ["path"],
      },
    },
    {
      name: "lidarr_get_rename_preview",
      annotations: READ_ONLY,
      description: "Preview how Lidarr would rename an artist's files (optionally one album) under the current naming settings: existing path and new path per file. Nothing changes.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1 },
          albumId: { type: "integer", minimum: 1, description: "Limit to one album (optional)" },
        },
        required: ["artistId"],
      },
    },
    {
      name: "lidarr_rename_files",
      annotations: OVERWRITES,
      description: "Rename and move an artist's files (optionally one album) to match the naming settings. Renames exactly the files shown by lidarr_get_rename_preview. Requires confirmed: true. Old folders holding non-audio files (e.g. folder.jpg) are left behind.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1 },
          albumId: { type: "integer", minimum: 1, description: "Limit to one album (optional)" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the rename" },
        },
        required: ["artistId", "confirmed"],
      },
    },
    {
      name: "lidarr_get_artist_genres",
      annotations: READ_ONLY,
      description: "Compact list of every Lidarr artist with its MusicBrainz artist ID and genres (for syncing genres to a media player such as Plex). Optionally only artists that have genres.",
      inputSchema: {
        type: "object" as const,
        properties: {
          onlyWithGenres: { type: "boolean", description: "Leave out artists with no genres (default false)" },
        },
        required: [],
      },
    },
    {
      name: "lidarr_get_retag_preview",
      annotations: READ_ONLY,
      description: "Preview the tag changes Lidarr would write to an artist's files (optionally one album) so they match the release Lidarr has on record: per file, each field's old and new value, plus a summary of how album titles would change. Nothing changes.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1 },
          albumId: { type: "integer", minimum: 1, description: "Limit to one album (optional)" },
          limit: { type: "integer", minimum: 1, maximum: 2000, description: "Max files to list in detail (default 50); the summary covers all files" },
        },
        required: ["artistId"],
      },
    },
    {
      name: "lidarr_retag_files",
      annotations: OVERWRITES,
      description: "Rewrite the tags in an artist's files (optionally one album) to match Lidarr's release data. Changes exactly the files shown by lidarr_get_retag_preview. Requires confirmed: true. Media players (Plex) need a library scan afterwards.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1 },
          albumId: { type: "integer", minimum: 1, description: "Limit to one album (optional)" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the retag" },
        },
        required: ["artistId", "confirmed"],
      },
    },
    {
      name: "lidarr_get_tagging_settings",
      annotations: READ_ONLY,
      description: "Read Lidarr's tag-writing settings (Settings > Metadata): whether Lidarr writes tags to new files, all files or none, and whether it scrubs existing tags.",
      inputSchema: { type: "object" as const, properties: {}, required: [] },
    },
    {
      name: "lidarr_update_naming",
      annotations: OVERWRITES,
      description: "Change Lidarr's naming settings. Only the fields given change; returns the settings before and after. New formats apply to new imports; existing files move only when renamed (lidarr_rename_files). Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          standardTrackFormat: { type: "string", description: "Folder + file pattern for single-disc releases, e.g. {Album Type}/{Album Title} [{Release Year}]/{track:00} - {Track Title}" },
          multiDiscTrackFormat: { type: "string", description: "Folder + file pattern for multi-disc releases" },
          artistFolderFormat: { type: "string", description: "Artist folder pattern" },
          renameTracks: { type: "boolean" },
          replaceIllegalCharacters: { type: "boolean" },
          colonReplacementFormat: { type: "integer", minimum: 0, maximum: 4 },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["confirmed"],
      },
    },
    {
      name: "lidarr_get_album_editions",
      annotations: READ_ONLY,
      description: "List the editions (MusicBrainz releases) Lidarr knows for an album: format, track count, country, label and which one is selected.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: { type: "integer", minimum: 1, description: "Album ID from lidarr_get_albums" },
        },
        required: ["albumId"],
      },
    },
    {
      name: "lidarr_set_album_edition",
      annotations: OVERWRITES,
      description: "Select which edition of an album Lidarr tracks (Edit Album > Release). Turns off automatic edition switching unless anyReleaseOk is true. Files already on disk are not changed. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: { type: "integer", minimum: 1, description: "Album ID" },
          releaseId: { type: "integer", minimum: 1, description: "Edition ID from lidarr_get_album_editions" },
          anyReleaseOk: { type: "boolean", description: "Let Lidarr switch to another edition on import (default false)" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["albumId", "releaseId", "confirmed"],
      },
    },
    {
      name: "lidarr_set_album_monitoring",
      annotations: OVERWRITES,
      description: "Monitor or unmonitor albums. Does not start a search, but monitored albums of a monitored artist can be downloaded automatically later. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumIds: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, maxItems: 200 },
          monitored: { type: "boolean" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["albumIds", "monitored", "confirmed"],
      },
    },
    {
      name: "lidarr_set_artist_monitoring",
      annotations: OVERWRITES,
      description: "Change an artist's monitored flag and/or whether newly listed albums are monitored (Monitor New Albums). Album flags are not changed. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          artistId: { type: "integer", minimum: 1, description: "Artist ID" },
          monitored: { type: "boolean" },
          monitorNewItems: { type: "string", enum: ["all", "none", "new"] },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the change" },
        },
        required: ["artistId", "confirmed"],
      },
    },
    {
      name: "lidarr_get_album_tracks",
      annotations: READ_ONLY,
      description: "List the tracks of an album's selected edition (or of a given edition): track ID, disc, number, title, length and whether a file is on disk.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: { type: "integer", minimum: 1, description: "Album ID (use this or releaseId)" },
          releaseId: { type: "integer", minimum: 1, description: "Edition ID from lidarr_get_album_editions (use this or albumId)" },
        },
        required: [],
      },
    },
    {
      name: "lidarr_search_releases",
      annotations: READ_ONLY,
      description: "Search the indexers for an album and list the results with quality, size, seeders and Lidarr's rejection reasons. Nothing is downloaded.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: { type: "integer", minimum: 1, description: "Album ID" },
          limit: { type: "integer", minimum: 1, maximum: 200, description: "Max results to list (default 40)" },
        },
        required: ["albumId"],
      },
    },
    {
      name: "lidarr_grab_release",
      annotations: TRIGGERS_SEARCH,
      description: "Download one exact release found by lidarr_search_releases. Any rejection reasons must be acknowledged word for word. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          albumId: { type: "integer", minimum: 1, description: "Album ID" },
          indexerId: { type: "integer", minimum: 1, description: "Indexer ID from the search result" },
          guid: { type: "string", minLength: 1, maxLength: 4096 },
          acknowledgedRejections: { type: "array", items: { type: "string" }, description: "Exact rejection reasons the user accepts" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the download" },
        },
        required: ["albumId", "indexerId", "guid", "confirmed"],
      },
    },
    {
      name: "lidarr_get_manual_import_candidates",
      annotations: READ_ONLY,
      description: "Scan a folder for audio files Lidarr could import: path, size, quality, Lidarr's suggested album and tracks, and rejection reasons. Nothing is imported.",
      inputSchema: {
        type: "object" as const,
        properties: {
          folder: { type: "string", description: "Absolute path inside the Lidarr container" },
          artistId: { type: "integer", minimum: 1, description: "Match against this artist (optional)" },
        },
        required: ["folder"],
      },
    },
    {
      name: "lidarr_manual_import",
      annotations: OVERWRITES,
      description: "Import chosen files as chosen tracks of an album's selected edition. importMode copy (default) keeps the originals; with hardlinks on, the library file and the original can share data, so later tag changes may show in both. Refuses tracks that already have a file unless replaceExistingFiles is true. Requires confirmed: true.",
      inputSchema: {
        type: "object" as const,
        properties: {
          folder: { type: "string", description: "Folder given to lidarr_get_manual_import_candidates" },
          artistId: { type: "integer", minimum: 1, description: "Artist ID" },
          albumId: { type: "integer", minimum: 1, description: "Album ID" },
          releaseId: { type: "integer", minimum: 1, description: "Selected edition ID" },
          files: {
            type: "array", minItems: 1, maxItems: 200,
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                trackIds: { type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, description: "Track IDs from lidarr_get_album_tracks" },
              },
              required: ["path", "trackIds"],
            },
          },
          importMode: { type: "string", enum: ["copy", "move"] },
          replaceExistingFiles: { type: "boolean", description: "Replace files already on those tracks (default false)" },
          confirmed: { type: "boolean", description: "Must be true; confirms the user approved the import" },
        },
        required: ["folder", "artistId", "albumId", "releaseId", "files", "confirmed"],
      },
    }
  );
}

// Prowlarr tools
if (clients.prowlarr) {
  TOOLS.push(
    {
      name: "prowlarr_get_indexers",
      annotations: READ_ONLY,
      description: "Get all configured indexers in Prowlarr",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: "prowlarr_search",
      annotations: READ_ONLY,
      description: "Search across all Prowlarr indexers",
      inputSchema: {
        type: "object" as const,
        properties: {
          query: {
            type: "string",
            description: "Search query",
          },
        },
        required: ["query"],
      },
    },
    {
      name: "prowlarr_test_indexers",
      annotations: TRIGGERS_REFRESH,
      description: "Test all indexers and return their health status",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    },
    {
      name: "prowlarr_get_stats",
      annotations: READ_ONLY,
      description: "Get indexer statistics (queries, grabs, failures)",
      inputSchema: {
        type: "object" as const,
        properties: {},
        required: [],
      },
    }
  );
}

// Cross-service search tool
TOOLS.push({
  name: "arr_search_all",
  annotations: READ_ONLY,
  description: "Search across all configured *arr services for any media",
  inputSchema: {
    type: "object" as const,
    properties: {
      term: {
        type: "string",
        description: "Search term",
      },
    },
    required: ["term"],
  },
});

// TRaSH Guides tools (always available - no *arr config required)
TOOLS.push(
  {
    name: "trash_list_profiles",
    annotations: READ_ONLY,
    description: "List available TRaSH Guides quality profiles for Radarr or Sonarr. Shows recommended profiles for different use cases (1080p, 4K, Remux, etc.)",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service to get profiles for",
        },
      },
      required: ["service"],
    },
  },
  {
    name: "trash_get_profile",
    annotations: READ_ONLY,
    description: "Get a specific TRaSH Guides quality profile with all custom format scores, quality settings, and implementation details",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        profile: {
          type: "string",
          description: "Profile name (e.g., 'remux-web-1080p', 'uhd-bluray-web', 'hd-bluray-web')",
        },
      },
      required: ["service", "profile"],
    },
  },
  {
    name: "trash_list_custom_formats",
    annotations: READ_ONLY,
    description: "List available TRaSH Guides custom formats. Can filter by category: hdr, audio, resolution, source, streaming, anime, unwanted, release, language",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        category: {
          type: "string",
          description: "Optional filter by category",
        },
      },
      required: ["service"],
    },
  },
  {
    name: "trash_get_naming",
    annotations: READ_ONLY,
    description: "Get TRaSH Guides recommended naming conventions for your media server (Plex, Emby, Jellyfin, or standard)",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        mediaServer: {
          type: "string",
          enum: ["plex", "emby", "jellyfin", "standard"],
          description: "Which media server you use",
        },
      },
      required: ["service", "mediaServer"],
    },
  },
  {
    name: "trash_get_quality_sizes",
    annotations: READ_ONLY,
    description: "Get TRaSH Guides recommended min/max/preferred sizes for each quality level",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        type: {
          type: "string",
          description: "Content type: 'movie', 'anime' for Radarr; 'series', 'anime' for Sonarr",
        },
      },
      required: ["service"],
    },
  },
  {
    name: "trash_compare_profile",
    annotations: READ_ONLY,
    description: "Compare your quality profile against TRaSH Guides recommendations. Shows missing custom formats, scoring differences, and quality settings. Requires the corresponding *arr service to be configured.",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        profileId: {
          type: "integer",
          minimum: 1,
          description: "Your quality profile ID to compare",
        },
        trashProfile: {
          type: "string",
          description: "TRaSH profile name to compare against",
        },
      },
      required: ["service", "profileId", "trashProfile"],
    },
  },
  {
    name: "trash_compare_naming",
    annotations: READ_ONLY,
    description: "Compare your naming configuration against TRaSH Guides recommendations. Requires the corresponding *arr service to be configured.",
    inputSchema: {
      type: "object" as const,
      properties: {
        service: {
          type: "string",
          enum: ["radarr", "sonarr"],
          description: "Which service",
        },
        mediaServer: {
          type: "string",
          enum: ["plex", "emby", "jellyfin", "standard"],
          description: "Which media server you use",
        },
      },
      required: ["service", "mediaServer"],
    },
  }
);

// Build a fresh MCP server instance with all request handlers registered.
// The HTTP transport builds a new instance per request (see startHttpServer)
// so concurrent / long-lived transports never share a single server. A shared
// server can only be connected to one transport at a time, which is why the
// old code funnelled every request through a serialized queue — and that queue
// deadlocked the moment a streamable client opened its long-lived GET (SSE)
// stream, since that request never completes.
function buildServer(): Server {
  const server = new Server(
    {
      name: "mcp-arr",
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );
  registerHandlers(server);
  return server;
}

// Module-level instance used by the stdio transport (single, long-lived session).
const server = buildServer();

type SearchEntry = {
  id: string;
  title: string;
  url: string;
  type: string;
  service: string;
  summary?: string;
};

function buildResourceUrl(path: string): string {
  return `mcp-arr://${path}`;
}

function jsonText(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

// Derived from the annotations, so a new write tool cannot be missed. A tool
// without an explicit readOnlyHint: true counts as a write tool.
function isReadOnlyTool(tool: Tool): boolean {
  return tool.annotations?.readOnlyHint === true;
}

function summarizeLidarrCommand(command: LidarrCommand) {
  return {
    id: command.id,
    name: command.name,
    status: command.status,
    message: command.message,
    queued: command.queued,
    started: command.started,
    ended: command.ended,
    duration: command.duration,
  };
}

function summarizeEdition(r: LidarrAlbumRelease) {
  return {
    id: r.id,
    title: r.title,
    disambiguation: r.disambiguation || undefined,
    format: r.format,
    discs: r.mediumCount,
    tracks: r.trackCount,
    country: r.country,
    label: r.label,
    status: r.status,
    musicBrainzId: r.foreignReleaseId,
    selected: r.monitored,
  };
}

function textError(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

type LibrarySort = { sortBy: "dateAdded" | "sizeOnDisk"; sortDir: "asc" | "desc" };

// Validates optional sortBy/sortDir. Returns undefined when no sort was requested.
function parseLibrarySort(args: { sortBy?: unknown; sortDir?: unknown }): LibrarySort | undefined | string {
  const { sortBy, sortDir } = args;
  if (sortBy === undefined) {
    return sortDir === undefined ? undefined : "sortDir requires sortBy";
  }
  if (sortBy !== "dateAdded" && sortBy !== "sizeOnDisk") {
    return "sortBy must be dateAdded or sizeOnDisk";
  }
  if (sortDir !== undefined && sortDir !== "asc" && sortDir !== "desc") {
    return "sortDir must be asc or desc";
  }
  return { sortBy, sortDir: sortDir ?? (sortBy === "dateAdded" ? "asc" : "desc") };
}

// Returns a sorted copy; the stable sort keeps library order for equal keys.
function sortLibrary<T>(items: T[], sort: LibrarySort, added: (item: T) => string | undefined, size: (item: T) => number | undefined): T[] {
  const sign = sort.sortDir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => sign * (sort.sortBy === "dateAdded"
    ? (Date.parse(added(a) ?? "") || 0) - (Date.parse(added(b) ?? "") || 0)
    : (size(a) ?? 0) - (size(b) ?? 0)));
}

async function runUnifiedSearch(query: string): Promise<SearchEntry[]> {
  const results: SearchEntry[] = [];
  const trimmedQuery = query.trim();

  if (trimmedQuery.length === 0) {
    return results;
  }

  const lowerQuery = trimmedQuery.toLowerCase();

  for (const service of ["radarr", "sonarr"] as const) {
    const profiles = await trashClient.listProfiles(service);
    results.push(
      ...profiles
        .filter((profile) =>
          profile.name.toLowerCase().includes(lowerQuery) ||
          profile.description?.toLowerCase().includes(lowerQuery)
        )
        .slice(0, 8)
        .map((profile) => ({
          id: `trash-profile:${service}:${profile.name}`,
          title: `${profile.name} (${service})`,
          url: buildResourceUrl(`trash/profile/${service}/${encodeURIComponent(profile.name)}`),
          type: "trash_profile",
          service,
          summary: profile.description?.replace(/<br>/g, " "),
        }))
    );
  }

  if (clients.sonarr) {
    const series = await clients.sonarr.searchSeries(trimmedQuery);
    results.push(
      ...series.slice(0, 5).map((item) => ({
        id: `arr:sonarr:series:${item.tvdbId}`,
        title: `${item.title}${item.year ? ` (${item.year})` : ""}`,
        url: buildResourceUrl(`arr/sonarr/series/${item.tvdbId}`),
        type: "series",
        service: "sonarr",
        summary: item.overview?.slice(0, 220),
      }))
    );
  }

  if (clients.radarr) {
    const movies = await clients.radarr.searchMovies(trimmedQuery);
    results.push(
      ...movies.slice(0, 5).map((item) => ({
        id: `arr:radarr:movie:${item.tmdbId}`,
        title: `${item.title}${item.year ? ` (${item.year})` : ""}`,
        url: buildResourceUrl(`arr/radarr/movie/${item.tmdbId}`),
        type: "movie",
        service: "radarr",
        summary: item.overview?.slice(0, 220),
      }))
    );
  }

  if (clients.lidarr) {
    const artists = await clients.lidarr.searchArtists(trimmedQuery);
    results.push(
      ...artists.slice(0, 5).map((item) => ({
        id: `arr:lidarr:artist:${item.foreignArtistId}`,
        title: item.artistName || item.title,
        url: buildResourceUrl(`arr/lidarr/artist/${item.foreignArtistId}`),
        type: "artist",
        service: "lidarr",
        summary: item.overview?.slice(0, 220),
      }))
    );
  }

  return results;
}

async function fetchSearchEntry(id: string): Promise<unknown> {
  const [kind, service, subtype, rawId] = id.split(":");

  if (kind === "trash-profile" && (service === "radarr" || service === "sonarr")) {
    const profile = await trashClient.getProfile(service, rawId);
    if (!profile) {
      throw new Error(`TRaSH profile '${rawId}' not found for ${service}`);
    }

    return {
      id,
      title: `${profile.name} (${service})`,
      url: buildResourceUrl(`trash/profile/${service}/${encodeURIComponent(profile.name)}`),
      service,
      type: "trash_profile",
      data: {
        name: profile.name,
        description: profile.trash_description?.replace(/<br>/g, "\n"),
        upgradeAllowed: profile.upgradeAllowed,
        cutoff: profile.cutoff,
        minFormatScore: profile.minFormatScore,
        cutoffFormatScore: profile.cutoffFormatScore,
        language: profile.language,
        qualities: profile.items,
        customFormats: Object.entries(profile.formatItems || {}).map(([name, trashId]) => ({
          name,
          trash_id: trashId,
        })),
      },
    };
  }

  if (kind !== "arr") {
    throw new Error(`Unsupported fetch id '${id}'`);
  }

  if (service === "sonarr" && subtype === "series" && clients.sonarr) {
    const tvdbId = Number(rawId);
    const matches = (await clients.sonarr.searchSeries(rawId)).filter((item) => item.tvdbId === tvdbId);
    return {
      id,
      title: matches[0]?.title || rawId,
      url: buildResourceUrl(`arr/sonarr/series/${rawId}`),
      service,
      type: subtype,
      data: matches.slice(0, 10),
    };
  }

  if (service === "radarr" && subtype === "movie" && clients.radarr) {
    const tmdbId = Number(rawId);
    const matches = (await clients.radarr.searchMovies(rawId)).filter((item) => item.tmdbId === tmdbId);
    return {
      id,
      title: matches[0]?.title || rawId,
      url: buildResourceUrl(`arr/radarr/movie/${rawId}`),
      service,
      type: subtype,
      data: matches.slice(0, 10),
    };
  }

  if (service === "lidarr" && subtype === "artist" && clients.lidarr) {
    const matches = (await clients.lidarr.searchArtists(rawId)).filter((item) => item.foreignArtistId === rawId);
    return {
      id,
      title: matches[0]?.artistName || matches[0]?.title || rawId,
      url: buildResourceUrl(`arr/lidarr/artist/${rawId}`),
      service,
      type: subtype,
      data: matches.slice(0, 10),
    };
  }

  throw new Error(`Unsupported or unavailable fetch target '${id}'`);
}

type QueueCapableClient = SonarrClient | RadarrClient | LidarrClient;

async function getPaginatedQueue(
  client: QueueCapableClient,
  args: { limit?: number; offset?: number } | undefined
) {
  const limit = Math.min(Math.max(Math.floor(args?.limit ?? 25), 1), 100);
  const offset = Math.max(Math.floor(args?.offset ?? 0), 0);
  const pageSize = 100;
  const records = [];
  let totalRecords = 0;
  let page = 1;

  while (true) {
    const queuePage = await client.getQueue(page, pageSize);
    totalRecords = queuePage.totalRecords;
    records.push(...queuePage.records);

    if (records.length >= totalRecords || queuePage.records.length === 0) {
      break;
    }

    page += 1;
  }

  const items = records.slice(offset, offset + limit).map((q) => ({
    id: q.id,
    title: q.title,
    status: q.status,
    progress: q.size > 0 ? ((1 - q.sizeleft / q.size) * 100).toFixed(1) + "%" : "unknown",
    timeLeft: q.timeleft,
    downloadClient: q.downloadClient,
    protocol: q.protocol,
    trackedDownloadStatus: q.trackedDownloadStatus,
    trackedDownloadState: q.trackedDownloadState,
    statusMessages: q.statusMessages ?? [],
    downloadId: q.downloadId,
    outputPath: q.outputPath,
    sizeBytes: q.size,
    sizeLeftBytes: q.sizeleft,
  }));

  return {
    total: totalRecords,
    returned: items.length,
    offset,
    limit,
    hasMore: offset + items.length < totalRecords,
    nextOffset: offset + items.length < totalRecords ? offset + items.length : null,
    items,
  };
}

// Registers the MCP request handlers on a server instance. Called by
// buildServer() for every server created (one per HTTP request, plus the
// module-level stdio instance).
function registerHandlers(server: Server): void {
// Handle list tools request
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: READ_ONLY_MODE ? TOOLS.filter(isReadOnlyTool) : TOOLS };
});

// Handle tool calls
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  if (
    toolInputElementCount(args, MAX_TOOL_INPUT_ELEMENTS) > MAX_TOOL_INPUT_ELEMENTS
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Invalid arguments for tool ${name}: arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
    );
  }

  const tool = TOOLS.find(t => t.name === name);
  if (READ_ONLY_MODE && tool && !isReadOnlyTool(tool)) {
    return textError(`${name} changes state and is disabled because ARR_READ_ONLY is set`);
  }

  try {
    if (tool) {
      validateToolArgs(tool, (args ?? {}) as Record<string, unknown>);
    }

    switch (name) {
      case "search": {
        const query = (args as { query: string }).query;
        const results = await runUnifiedSearch(query);
        return jsonText({ results });
      }

      case "fetch": {
        const id = (args as { id: string }).id;
        const result = await fetchSearchEntry(id);
        return jsonText(result);
      }

      case "arr_status": {
        const statuses: Record<string, unknown> = {};
        for (const service of configuredServices) {
          try {
            const client = clients[service.name];
            if (client) {
              const status = await client.getStatus();
              statuses[service.name] = {
                configured: true,
                connected: true,
                version: status.version,
                appName: status.appName,
              };
            }
          } catch (error) {
            statuses[service.name] = {
              configured: true,
              connected: false,
              error: errorText(error),
            };
          }
        }
        // Add unconfigured services
        for (const service of services) {
          if (!statuses[service.name]) {
            statuses[service.name] = { configured: false };
          }
        }
        return jsonText(statuses);
      }

      // Dynamic config tool handlers
      // Quality Profiles
      case "sonarr_get_quality_profiles":
      case "radarr_get_quality_profiles":
      case "lidarr_get_quality_profiles": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const profiles = await client.getQualityProfiles();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: profiles.length,
              profiles: profiles.map(p => ({
                id: p.id,
                name: p.name,
                upgradeAllowed: p.upgradeAllowed,
                cutoff: p.cutoff,
                upgradeUntil: cutoffName(p),
                allowedQualities: p.items
                  .filter(i => i.allowed)
                  .map(i => i.quality?.name || i.name || (i.items?.map(q => q.quality.name).join(', ')))
                  .filter(Boolean),
                customFormats: p.formatItems?.filter(f => f.score !== 0).map(f => ({
                  name: f.name,
                  score: f.score,
                })) || [],
                minFormatScore: p.minFormatScore,
                cutoffFormatScore: p.cutoffFormatScore,
              })),
            }, null, 2),
          }],
        };
      }

      case "sonarr_update_quality_profile":
      case "radarr_update_quality_profile":
      case "lidarr_update_quality_profile": {
        const serviceName = name.split('_')[0] as 'sonarr' | 'radarr' | 'lidarr';
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const { profileId, confirmed, ...changes } = args as { profileId: number; confirmed: boolean; upgradeAllowed?: boolean; upgradeUntil?: string; allowQualities?: string[]; disallowQualities?: string[] };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the profile change");
        if (Object.keys(changes).length === 0) return textError("Give at least one of upgradeAllowed, upgradeUntil, allowQualities or disallowQualities");
        const { before, after } = await client.updateQualityProfile(profileId, changes);
        const summary = (p: typeof before) => ({
          upgradeAllowed: p.upgradeAllowed,
          upgradeUntil: cutoffName(p),
          allowedQualities: p.items.filter(i => i.allowed).map(i => i.quality?.name ?? i.name),
        });
        return jsonText({ id: after.id, name: after.name, before: summary(before), after: summary(after) });
      }

      case "sonarr_get_cutoff_unmet": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { page = 1, pageSize = 25 } = (args ?? {}) as { page?: number; pageSize?: number };
        const result = await clients.sonarr.getCutoffUnmet<Episode & { series?: Series }>(page, pageSize);
        return jsonText({
          total: result.totalRecords, page, pageSize,
          episodes: result.records.map(e => ({
            id: e.id, seriesId: e.seriesId, series: e.series?.title, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber,
            title: e.title, quality: e.episodeFile?.quality?.quality?.name, qualityProfileId: e.series?.qualityProfileId,
          })),
        });
      }

      case "radarr_get_cutoff_unmet": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { page = 1, pageSize = 25 } = (args ?? {}) as { page?: number; pageSize?: number };
        const result = await clients.radarr.getCutoffUnmet<Movie>(page, pageSize);
        // Radarr's cutoff list leaves out movieFile, so take it from the library.
        const files = new Map((await clients.radarr.getMovies()).map(m => [m.id, m.movieFile]));
        return jsonText({
          total: result.totalRecords, page, pageSize,
          movies: result.records.map(m => {
            const file = m.movieFile ?? files.get(m.id);
            return {
              id: m.id, title: m.title, year: m.year, hasFile: file !== undefined, quality: file?.quality?.quality?.name,
              size: formatBytes(file?.size || 0), qualityProfileId: m.qualityProfileId,
            };
          }),
        });
      }

      case "sonarr_search_season": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { seriesId, seasonNumber } = args as { seriesId: number; seasonNumber: number };
        const result = await clients.sonarr.searchSeason(seriesId, seasonNumber);
        return jsonText({ success: true, message: `Search triggered for season ${seasonNumber}`, commandId: result.id });
      }

      case "sonarr_update_series": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { seriesId, qualityProfileId, monitored, monitorSeasons = [], unmonitorSeasons = [], confirmed } = args as {
          seriesId: number; qualityProfileId?: number; monitored?: boolean; monitorSeasons?: number[]; unmonitorSeasons?: number[]; confirmed: boolean;
        };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the series change");
        if (qualityProfileId === undefined && monitored === undefined && !monitorSeasons.length && !unmonitorSeasons.length) {
          return textError("Give at least one of qualityProfileId, monitored, monitorSeasons or unmonitorSeasons");
        }
        const series = await clients.sonarr.getSeriesById(seriesId);
        const known = series.seasons.map(season => season.seasonNumber);
        const unknown = [...monitorSeasons, ...unmonitorSeasons].filter(n => !known.includes(n));
        if (unknown.length) return textError(`"${series.title}" has no season ${unknown.join(', ')}; it has ${known.join(', ')}`);
        if (monitorSeasons.some(n => unmonitorSeasons.includes(n))) return textError("The same season is in monitorSeasons and unmonitorSeasons");
        if (qualityProfileId !== undefined) series.qualityProfileId = qualityProfileId;
        if (monitored !== undefined) series.monitored = monitored;
        for (const season of series.seasons) {
          if (monitorSeasons.includes(season.seasonNumber)) season.monitored = true;
          if (unmonitorSeasons.includes(season.seasonNumber)) season.monitored = false;
        }
        await clients.sonarr.updateSeries(series);
        const updated = await clients.sonarr.getSeriesById(seriesId);
        return jsonText({
          id: updated.id, title: updated.title, qualityProfileId: updated.qualityProfileId, monitored: updated.monitored,
          seasons: updated.seasons.map(season => ({ seasonNumber: season.seasonNumber, monitored: season.monitored })),
        });
      }

      // Health checks
      case "sonarr_get_health":
      case "radarr_get_health":
      case "lidarr_get_health": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const health = await client.getHealth();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              issueCount: health.length,
              issues: health.map(h => ({
                source: h.source,
                type: h.type,
                message: h.message,
                wikiUrl: h.wikiUrl,
              })),
              status: health.length === 0 ? 'healthy' : 'issues detected',
            }, null, 2),
          }],
        };
      }

      // Root folders
      case "sonarr_get_root_folders":
      case "radarr_get_root_folders":
      case "lidarr_get_root_folders": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const folders = await client.getRootFoldersDetailed();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: folders.length,
              folders: folders.map(f => ({
                id: f.id,
                path: f.path,
                accessible: f.accessible,
                freeSpace: formatBytes(f.freeSpace),
                freeSpaceBytes: f.freeSpace,
                unmappedFolders: f.unmappedFolders?.length || 0,
              })),
            }, null, 2),
          }],
        };
      }

      // Download clients
      case "sonarr_get_download_clients":
      case "radarr_get_download_clients":
      case "lidarr_get_download_clients": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const downloadClients = await client.getDownloadClients();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: downloadClients.length,
              clients: downloadClients.map(c => ({
                id: c.id,
                name: c.name,
                implementation: c.implementationName,
                protocol: c.protocol,
                enabled: c.enable,
                priority: c.priority,
                removeCompletedDownloads: c.removeCompletedDownloads,
                removeFailedDownloads: c.removeFailedDownloads,
                tags: c.tags,
              })),
            }, null, 2),
          }],
        };
      }

      // Naming config
      case "sonarr_get_naming":
      case "radarr_get_naming":
      case "lidarr_get_naming": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const naming = await client.getNamingConfig();
        return {
          content: [{
            type: "text",
            text: JSON.stringify(naming, null, 2),
          }],
        };
      }

      // Tags
      case "sonarr_get_tags":
      case "radarr_get_tags":
      case "lidarr_get_tags": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);
        const tags = await client.getTags();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: tags.length,
              tags: tags.map(t => ({ id: t.id, label: t.label })),
            }, null, 2),
          }],
        };
      }

      // Comprehensive setup review
      case "sonarr_review_setup":
      case "radarr_review_setup":
      case "lidarr_review_setup": {
        const serviceName = name.split('_')[0] as keyof typeof clients;
        const client = clients[serviceName];
        if (!client) throw new Error(`${serviceName} not configured`);

        // Gather all configuration data
        const [status, health, qualityProfiles, qualityDefinitions, downloadClients, naming, mediaManagement, rootFolders, tags, indexers] = await Promise.all([
          client.getStatus(),
          client.getHealth(),
          client.getQualityProfiles(),
          client.getQualityDefinitions(),
          client.getDownloadClients(),
          client.getNamingConfig(),
          client.getMediaManagement(),
          client.getRootFoldersDetailed(),
          client.getTags(),
          client.getIndexers(),
        ]);

        // For Lidarr, also get metadata profiles
        let metadataProfiles = null;
        if (serviceName === 'lidarr' && clients.lidarr) {
          metadataProfiles = await clients.lidarr.getMetadataProfiles();
        }

        const review = {
          service: serviceName,
          version: status.version,
          appName: status.appName,
          platform: {
            os: status.osName,
            isDocker: status.isDocker,
          },
          health: {
            issueCount: health.length,
            issues: health,
          },
          storage: {
            rootFolders: rootFolders.map(f => ({
              path: f.path,
              accessible: f.accessible,
              freeSpace: formatBytes(f.freeSpace),
              freeSpaceBytes: f.freeSpace,
              unmappedFolderCount: f.unmappedFolders?.length || 0,
            })),
          },
          qualityProfiles: qualityProfiles.map(p => ({
            id: p.id,
            name: p.name,
            upgradeAllowed: p.upgradeAllowed,
            cutoff: p.cutoff,
            allowedQualities: p.items
              .filter(i => i.allowed)
              .map(i => i.quality?.name || i.name || (i.items?.map(q => q.quality.name).join(', ')))
              .filter(Boolean),
            customFormatsWithScores: p.formatItems?.filter(f => f.score !== 0).length || 0,
            minFormatScore: p.minFormatScore,
          })),
          qualityDefinitions: qualityDefinitions.map(d => ({
            quality: d.quality.name,
            minSize: d.minSize + ' MB/min',
            maxSize: d.maxSize === 0 ? 'unlimited' : d.maxSize + ' MB/min',
            preferredSize: d.preferredSize + ' MB/min',
          })),
          downloadClients: downloadClients.map(c => ({
            name: c.name,
            type: c.implementationName,
            protocol: c.protocol,
            enabled: c.enable,
            priority: c.priority,
          })),
          indexers: indexers.map(i => ({
            name: i.name,
            protocol: i.protocol,
            enableRss: i.enableRss,
            enableAutomaticSearch: i.enableAutomaticSearch,
            enableInteractiveSearch: i.enableInteractiveSearch,
            priority: i.priority,
          })),
          naming: naming,
          mediaManagement: {
            recycleBin: mediaManagement.recycleBin || 'not set',
            recycleBinCleanupDays: mediaManagement.recycleBinCleanupDays,
            downloadPropersAndRepacks: mediaManagement.downloadPropersAndRepacks,
            deleteEmptyFolders: mediaManagement.deleteEmptyFolders,
            copyUsingHardlinks: mediaManagement.copyUsingHardlinks,
            importExtraFiles: mediaManagement.importExtraFiles,
            extraFileExtensions: mediaManagement.extraFileExtensions,
          },
          tags: tags.map(t => t.label),
          ...(metadataProfiles && { metadataProfiles }),
        };

        return {
          content: [{
            type: "text",
            text: JSON.stringify(review, null, 2),
          }],
        };
      }

      // Sonarr handlers
      case 'radarr_get_manual_import_candidates': {
        if (!clients.radarr) throw new Error('Radarr not configured');
        return jsonText(await clients.radarr.getManualImportCandidates((args ?? {}) as Parameters<typeof clients.radarr.getManualImportCandidates>[0]));
      }
      case 'radarr_manual_import': {
        if (!clients.radarr) throw new Error('Radarr not configured');
        const v = (args ?? {}) as { folder?: string; downloadId?: string; files: Parameters<typeof clients.radarr.manualImport>[1]; importMode: string; confirmed: boolean };
        const command = await clients.radarr.manualImport(v, v.files, v.importMode, v.confirmed);
        return jsonText({ submitted: true, imported: false, command, nextStep: 'Check radarr_get_command, queue and movie files before considering the import complete or retrying.' });
      }
      case 'radarr_get_command': {
        if (!clients.radarr) throw new Error('Radarr not configured');
        return jsonText(await clients.radarr.getCommand((args as { commandId: number })?.commandId));
      }
      case "sonarr_grab_release": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const input = args as { episodeId: number; indexerId: number; guid: string; confirmed: boolean; acknowledgedRejections?: string[] };
        if (!Number.isSafeInteger(input?.episodeId) || input.episodeId <= 0 ||
          !Number.isSafeInteger(input?.indexerId) || input.indexerId <= 0 ||
          typeof input?.guid !== "string" || !input.guid.trim() || input.guid.length > 2048) {
          return textError("Valid episodeId, indexerId and release guid are required");
        }
        if (input.acknowledgedRejections !== undefined && (!Array.isArray(input.acknowledgedRejections) || input.acknowledgedRejections.some(r => typeof r !== 'string'))) return textError('Invalid acknowledgedRejections');
        if (input.confirmed !== true) {
          return textError("Explicit user approval is required before grabbing a release");
        }
        const result = await clients.sonarr.grabEpisodeRelease(input.episodeId, input.indexerId, input.guid, input.acknowledgedRejections);
        return jsonText({ grabbed: true, episodeId: input.episodeId, result });
      }
      case "radarr_grab_release": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const input = args as { movieId: number; indexerId: number; guid: string; confirmed: boolean; acknowledgedRejections?: string[] };
        if (!Number.isSafeInteger(input?.movieId) || input.movieId <= 0 ||
          !Number.isSafeInteger(input?.indexerId) || input.indexerId <= 0 ||
          typeof input?.guid !== "string" || !input.guid.trim() || input.guid.length > 2048) {
          return textError("Valid movieId, indexerId and release guid are required");
        }
        if (input.acknowledgedRejections !== undefined && (!Array.isArray(input.acknowledgedRejections) || input.acknowledgedRejections.some(r => typeof r !== 'string'))) return textError('Invalid acknowledgedRejections');
        if (input.confirmed !== true) {
          return textError("Explicit user approval is required before grabbing a release");
        }
        const result = await clients.radarr.grabMovieRelease(input.movieId, input.indexerId, input.guid, input.acknowledgedRejections);
        return jsonText({ grabbed: true, movieId: input.movieId, result });
      }
      case "sonarr_get_episode_releases": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const input = args as { episodeId: number; limit?: number; offset?: number };
        if (!Number.isSafeInteger(input?.episodeId) || input.episodeId <= 0) {
          return textError("episodeId must be a positive integer");
        }
        const limit = input.limit ?? 25;
        const offset = input.offset ?? 0;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) {
          return textError("limit must be 1-100 and offset must be a non-negative integer");
        }
        const releases = await clients.sonarr.getEpisodeReleases(input.episodeId);
        const page = releases.slice(offset, offset + limit);
        return jsonText({
          episodeId: input.episodeId,
          total: releases.length,
          returned: page.length,
          offset,
          hasMore: offset + page.length < releases.length,
          nextOffset: offset + page.length < releases.length ? offset + page.length : null,
          releases: page.map(release => ({
            title: release.title ?? null,
            guid: release.guid ?? null,
            indexerId: release.indexerId ?? null,
            sizeBytes: release.size ?? null,
            quality: release.quality?.quality?.name ?? null,
            resolution: release.quality?.quality?.resolution ?? null,
            indexer: release.indexer ?? null,
            protocol: release.protocol ?? null,
            languages: release.languages?.map(l => l.name).filter(Boolean) ?? [],
            rejected: release.rejected ?? false,
            rejections: release.rejections ?? [],
            customFormatScore: release.customFormatScore ?? null,
            seeders: release.seeders ?? null,
            leechers: release.leechers ?? null,
            ageDays: release.age ?? null,
            downloadAllowed: release.downloadAllowed ?? null,
          })),
        });
      }
      case "radarr_get_movie_releases": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const input = args as { movieId: number; limit?: number; offset?: number };
        if (!Number.isSafeInteger(input?.movieId) || input.movieId <= 0) {
          return textError("movieId must be a positive integer");
        }
        const limit = input.limit ?? 25;
        const offset = input.offset ?? 0;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) {
          return textError("limit must be 1-100 and offset must be a non-negative integer");
        }
        const releases = await clients.radarr.getMovieReleases(input.movieId);
        const page = releases.slice(offset, offset + limit);
        return jsonText({
          movieId: input.movieId,
          total: releases.length,
          returned: page.length,
          offset,
          hasMore: offset + page.length < releases.length,
          nextOffset: offset + page.length < releases.length ? offset + page.length : null,
          releases: page.map(release => ({
            title: release.title ?? null,
            guid: release.guid ?? null,
            indexerId: release.indexerId ?? null,
            sizeBytes: release.size ?? null,
            quality: release.quality?.quality?.name ?? null,
            resolution: release.quality?.quality?.resolution ?? null,
            indexer: release.indexer ?? null,
            protocol: release.protocol ?? null,
            languages: release.languages?.map(l => l.name).filter(Boolean) ?? [],
            rejected: release.rejected ?? false,
            rejections: release.rejections ?? [],
            customFormatScore: release.customFormatScore ?? null,
            seeders: release.seeders ?? null,
            leechers: release.leechers ?? null,
            ageDays: release.age ?? null,
            downloadAllowed: release.downloadAllowed ?? null,
          })),
        });
      }
      case "sonarr_get_episode_files": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const input = args as { seriesId: number; limit?: number; offset?: number; fields?: "summary" | "full" };
        if (!Number.isSafeInteger(input?.seriesId) || input.seriesId <= 0) {
          return textError("seriesId must be a positive integer");
        }
        const limit = input.limit === undefined ? 25 : input.limit;
        const offset = input.offset === undefined ? 0 : input.offset;
        const fields = input.fields ?? "summary";
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) {
          return textError("limit must be 1-100 and offset must be a non-negative integer");
        }
        if (fields !== "summary" && fields !== "full") {
          return textError("fields must be summary or full");
        }
        const files = await clients.sonarr.getEpisodeFiles(input.seriesId);
        const page = files.slice(offset, offset + limit);
        return jsonText({
          seriesId: input.seriesId,
          fields,
          total: files.length,
          returned: page.length,
          offset,
          limit,
          hasMore: offset + page.length < files.length,
          nextOffset: offset + page.length < files.length ? offset + page.length : null,
          files: page.map(f => fields === "summary" ? ({
            id: f.id,
            sizeBytes: f.size,
            videoCodec: f.mediaInfo?.videoCodec ?? null,
            videoBitrate: f.mediaInfo?.videoBitrate ?? null,
            audioCodec: f.mediaInfo?.audioCodec ?? null,
            resolution: f.mediaInfo?.resolution ?? null,
            quality: f.quality?.quality?.name ?? null,
            mediaInfoAvailable: f.mediaInfo != null,
          }) : ({
            id: f.id,
            seasonNumber: f.seasonNumber,
            relativePath: f.relativePath,
            sizeBytes: f.size,
            sceneName: f.sceneName,
            releaseGroup: f.releaseGroup,
            quality: f.quality?.quality?.name,
            resolution: f.quality?.quality?.resolution,
            mediaInfo: f.mediaInfo ?? null,
          })),
        });
      }
      case "radarr_get_movie_files": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const input = args as { movieId: number; limit?: number; offset?: number; fields?: "summary" | "full" };
        if (!Number.isSafeInteger(input?.movieId) || input.movieId <= 0) {
          return textError("movieId must be a positive integer");
        }
        const limit = input.limit === undefined ? 25 : input.limit;
        const offset = input.offset === undefined ? 0 : input.offset;
        const fields = input.fields ?? "summary";
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isSafeInteger(offset) || offset < 0) {
          return textError("limit must be 1-100 and offset must be a non-negative integer");
        }
        if (fields !== "summary" && fields !== "full") {
          return textError("fields must be summary or full");
        }
        const files = await clients.radarr.getMovieFiles(input.movieId);
        const page = files.slice(offset, offset + limit);
        return jsonText({
          movieId: input.movieId,
          fields,
          total: files.length,
          returned: page.length,
          offset,
          limit,
          hasMore: offset + page.length < files.length,
          nextOffset: offset + page.length < files.length ? offset + page.length : null,
          files: page.map(f => fields === "full" ? ({
            id: f.id,
            movieId: f.movieId,
            relativePath: f.relativePath,
            sizeBytes: f.size,
            sceneName: f.sceneName,
            releaseGroup: f.releaseGroup,
            quality: f.quality?.quality?.name,
            mediaInfo: f.mediaInfo ?? null,
          }) : ({
            id: f.id,
            sizeBytes: f.size,
            quality: f.quality?.quality?.name,
            videoCodec: f.mediaInfo?.videoCodec ?? null,
            audioCodec: f.mediaInfo?.audioCodec ?? null,
            audioChannels: f.mediaInfo?.audioChannels ?? null,
            resolution: f.mediaInfo?.resolution ?? null,
          })),
        });
      }
      case "sonarr_get_series": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { limit = 25, offset = 0, search, sortBy, sortDir } = args as {
          limit?: number;
          offset?: number;
          search?: string;
          sortBy?: unknown;
          sortDir?: unknown;
        };
        const sort = parseLibrarySort({ sortBy, sortDir });
        if (typeof sort === "string") return textError(sort);
        const normalizedLimit = Math.max(1, Math.min(limit, 100));
        const normalizedOffset = Math.max(0, offset);
        const filter = search?.trim().toLowerCase();

        const allSeries = await clients.sonarr.getSeries();
        const filteredSeries = filter
          ? allSeries.filter(s => s.title.toLowerCase().includes(filter))
          : allSeries;
        // Sort before pagination so offset/limit page through the sorted order.
        const sortedSeries = sort
          ? sortLibrary(filteredSeries, sort, s => s.added, s => s.statistics?.sizeOnDisk)
          : filteredSeries;
        const pagedSeries = sortedSeries.slice(normalizedOffset, normalizedOffset + normalizedLimit);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              total: allSeries.length,
              filteredCount: filteredSeries.length,
              returned: pagedSeries.length,
              offset: normalizedOffset,
              limit: normalizedLimit,
              hasMore: normalizedOffset + normalizedLimit < filteredSeries.length,
              nextOffset: normalizedOffset + normalizedLimit < filteredSeries.length
                ? normalizedOffset + normalizedLimit
                : null,
              search: search ?? null,
              ...sort,
              series: pagedSeries.map(s => ({
                id: s.id,
                title: s.title,
                year: s.year,
                status: s.status,
                network: s.network,
                seasons: s.statistics?.seasonCount,
                episodes: s.statistics?.episodeFileCount + '/' + s.statistics?.totalEpisodeCount,
                sizeOnDisk: formatBytes(s.statistics?.sizeOnDisk || 0),
                monitored: s.monitored,
              })),
            }, null, 2),
          }],
        };
      }

      case "sonarr_search": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const term = (args as { term: string }).term;
        const results = await clients.sonarr.searchSeries(term);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: results.length,
              results: results.slice(0, 10).map(r => ({
                title: r.title,
                year: r.year,
                tvdbId: r.tvdbId,
                overview: r.overview?.substring(0, 200) + (r.overview && r.overview.length > 200 ? '...' : ''),
              })),
            }, null, 2),
          }],
        };
      }

      case "sonarr_get_queue": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        return jsonText(await getPaginatedQueue(clients.sonarr, args as { limit?: number; offset?: number }));
      }

      case "sonarr_get_calendar": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const days = (args as { days?: number })?.days || 7;
        const start = new Date().toISOString().split('T')[0];
        const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const calendar = await clients.sonarr.getCalendar(start, end);
        return {
          content: [{ type: "text", text: JSON.stringify(calendar, null, 2) }],
        };
      }

      case "sonarr_get_episodes": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { seriesId, seasonNumber } = args as { seriesId: number; seasonNumber?: number };
        const episodes = await clients.sonarr.getEpisodes(seriesId, seasonNumber);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: episodes.length,
              episodes: episodes.map(e => ({
                id: e.id,
                seasonNumber: e.seasonNumber,
                episodeNumber: e.episodeNumber,
                title: e.title,
                airDate: e.airDate,
                hasFile: e.hasFile,
                monitored: e.monitored,
              })),
            }, null, 2),
          }],
        };
      }

      case "sonarr_search_missing": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const seriesId = (args as { seriesId: number }).seriesId;
        const result = await clients.sonarr.searchMissing(seriesId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for missing episodes`,
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "sonarr_search_episode": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const episodeIds = (args as { episodeIds: number[] }).episodeIds;
        const result = await clients.sonarr.searchEpisode(episodeIds);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for ${episodeIds.length} episode(s)`,
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "sonarr_refresh_series": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const seriesId = (args as { seriesId: number }).seriesId;
        const series = await clients.sonarr.getSeriesById(seriesId);
        const result = await clients.sonarr.refreshSeries(seriesId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Refresh triggered for series`,
              series: {
                id: series.id,
                title: series.title,
                year: series.year,
              },
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "sonarr_add_series": {
        if (!clients.sonarr) throw new Error("Sonarr not configured");
        const { tvdbId, title, qualityProfileId, rootFolderPath, monitored, seasonFolder, tags } = args as {
          tvdbId: number; title: string; qualityProfileId: number; rootFolderPath: string;
          monitored?: boolean; seasonFolder?: boolean; tags?: number[];
        };
        const added = await clients.sonarr.addSeries({
          tvdbId, title, qualityProfileId, rootFolderPath, monitored, seasonFolder, tags: tags ?? [],
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Added "${added.title}" (${added.year}) to Sonarr`,
              id: added.id,
              path: added.path,
              monitored: added.monitored,
            }, null, 2),
          }],
        };
      }

      // Radarr handlers
      case "radarr_get_movies": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { limit = 25, offset = 0, search, sortBy, sortDir } = args as {
          limit?: number;
          offset?: number;
          search?: string;
          sortBy?: unknown;
          sortDir?: unknown;
        };
        const sort = parseLibrarySort({ sortBy, sortDir });
        if (typeof sort === "string") return textError(sort);
        const normalizedLimit = Math.max(1, Math.min(limit, 100));
        const normalizedOffset = Math.max(0, offset);
        const filter = search?.trim().toLowerCase();

        const allMovies = await clients.radarr.getMovies();
        const filteredMovies = filter
          ? allMovies.filter(m => m.title.toLowerCase().includes(filter))
          : allMovies;
        // Sort before pagination so offset/limit page through the sorted order.
        const sortedMovies = sort
          ? sortLibrary(filteredMovies, sort, m => m.added, m => m.sizeOnDisk)
          : filteredMovies;
        const pagedMovies = sortedMovies.slice(normalizedOffset, normalizedOffset + normalizedLimit);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              total: allMovies.length,
              filteredCount: filteredMovies.length,
              returned: pagedMovies.length,
              offset: normalizedOffset,
              limit: normalizedLimit,
              hasMore: normalizedOffset + normalizedLimit < filteredMovies.length,
              nextOffset: normalizedOffset + normalizedLimit < filteredMovies.length
                ? normalizedOffset + normalizedLimit
                : null,
              search: search ?? null,
              ...sort,
              movies: pagedMovies.map(m => ({
                id: m.id,
                title: m.title,
                year: m.year,
                status: m.status,
                hasFile: m.hasFile,
                sizeOnDisk: formatBytes(m.sizeOnDisk),
                monitored: m.monitored,
                studio: m.studio,
                qualityProfileId: m.qualityProfileId,
                ...(m.movieFile ? {
                  quality: m.movieFile.quality?.quality?.name ?? null,
                  resolution: m.movieFile.mediaInfo?.resolution ?? null,
                  videoCodec: m.movieFile.mediaInfo?.videoCodec ?? null,
                  videoDynamicRange: m.movieFile.mediaInfo?.videoDynamicRange ?? null,
                  audioCodec: m.movieFile.mediaInfo?.audioCodec ?? null,
                  audioChannels: m.movieFile.mediaInfo?.audioChannels ?? null,
                } : {}),
                ratings: Object.fromEntries(
                  Object.entries(m.ratings || {})
                    .filter(([, v]) => v && v.value > 0)
                    .map(([k, v]) => [k, v.value])
                ),
              })),
            }, null, 2),
          }],
        };
      }

      case "radarr_search": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const term = (args as { term: string }).term;
        const results = await clients.radarr.searchMovies(term);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: results.length,
              results: results.slice(0, 10).map(r => ({
                title: r.title,
                year: r.year,
                tmdbId: r.tmdbId,
                imdbId: r.imdbId,
                overview: r.overview?.substring(0, 200) + (r.overview && r.overview.length > 200 ? '...' : ''),
              })),
            }, null, 2),
          }],
        };
      }

      case "radarr_get_queue": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        return jsonText(await getPaginatedQueue(clients.radarr, args as { limit?: number; offset?: number }));
      }

      case "radarr_get_calendar": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const days = (args as { days?: number })?.days || 30;
        const start = new Date().toISOString().split('T')[0];
        const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const calendar = await clients.radarr.getCalendar(start, end);
        return {
          content: [{ type: "text", text: JSON.stringify(calendar, null, 2) }],
        };
      }

      case "radarr_search_movie": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const movieId = (args as { movieId: number }).movieId;
        const result = await clients.radarr.searchMovie(movieId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for movie`,
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "radarr_refresh_movie": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const movieId = (args as { movieId: number }).movieId;
        const movie = await clients.radarr.getMovieById(movieId);
        const result = await clients.radarr.refreshMovie(movieId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Refresh triggered for movie`,
              movie: {
                id: movie.id,
                title: movie.title,
                year: movie.year,
              },
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "radarr_add_movie": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { tmdbId, title, qualityProfileId, rootFolderPath, monitored, minimumAvailability, tags } = args as {
          tmdbId: number; title: string; qualityProfileId: number; rootFolderPath: string;
          monitored?: boolean; minimumAvailability?: string; tags?: number[];
        };
        const added = await clients.radarr.addMovie({
          tmdbId, title, qualityProfileId, rootFolderPath, monitored, minimumAvailability, tags: tags ?? [],
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Added "${added.title}" (${added.year}) to Radarr`,
              id: added.id,
              path: added.path,
              monitored: added.monitored,
            }, null, 2),
          }],
        };
      }

      case "radarr_set_file_quality": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { movieFileIds, quality, confirmed } = args as { movieFileIds: number[]; quality: string; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the quality change");
        if (movieFileIds.length === 0) return textError("Give at least one movieFileId");
        const { before, after } = await clients.radarr.setMovieFileQuality(movieFileIds, quality);
        return jsonText({
          files: after.map((f, i) => ({ id: f.id, movieId: f.movieId, file: f.relativePath, before: before[i]?.quality?.quality?.name, after: f.quality?.quality?.name })),
        });
      }

      case "radarr_update_movie": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { movieId, qualityProfileId, monitored, minimumAvailability, tags, path } = args as {
          movieId: number; qualityProfileId?: number; monitored?: boolean;
          minimumAvailability?: string; tags?: number[]; path?: string;
        };
        // Fetch the full movie object first
        const movie = await clients.radarr.getMovieById(movieId);
        // Apply updates
        if (qualityProfileId !== undefined) movie.qualityProfileId = qualityProfileId;
        if (monitored !== undefined) movie.monitored = monitored;
        if (minimumAvailability !== undefined) movie.minimumAvailability = minimumAvailability;
        if (tags !== undefined) movie.tags = tags;
        if (path !== undefined) movie.path = path;
        const updated = await clients.radarr.updateMovie(movie);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Updated "${updated.title}" (${updated.year})`,
              movie: {
                id: updated.id,
                title: updated.title,
                year: updated.year,
                qualityProfileId: updated.qualityProfileId,
                monitored: updated.monitored,
                minimumAvailability: updated.minimumAvailability,
                tags: updated.tags,
                path: updated.path,
              },
            }, null, 2),
          }],
        };
      }

      case "radarr_delete_queue_item": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { queueId, removeFromClient = true, blocklist = false } = args as {
          queueId: number; removeFromClient?: boolean; blocklist?: boolean;
        };
        await clients.radarr.deleteQueueItem(queueId, { removeFromClient, blocklist });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Removed queue item ${queueId}${blocklist ? ' and added to blocklist' : ''}`,
              queueId,
              removedFromClient: removeFromClient,
              blocklisted: blocklist,
            }, null, 2),
          }],
        };
      }

      case "radarr_search_movies": {
        if (!clients.radarr) throw new Error("Radarr not configured");
        const { movieIds } = args as { movieIds: number[] };
        if (!movieIds || movieIds.length === 0) throw new Error("movieIds array is required and must not be empty");
        const result = await clients.radarr.searchMoviesBulk(movieIds);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for ${movieIds.length} movie(s)`,
              commandId: result.id,
              movieIds,
            }, null, 2),
          }],
        };
      }

      // Lidarr handlers
      case "lidarr_get_artists": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const artists = await clients.lidarr.getArtists();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: artists.length,
              artists: artists.map(a => ({
                id: a.id,
                artistName: a.artistName,
                status: a.status,
                albums: a.statistics?.albumCount,
                tracks: a.statistics?.trackFileCount + '/' + a.statistics?.totalTrackCount,
                sizeOnDisk: formatBytes(a.statistics?.sizeOnDisk || 0),
                monitored: a.monitored,
              })),
            }, null, 2),
          }],
        };
      }

      case "lidarr_search": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const a = args as { term?: string; query?: string; artist?: string; name?: string };
        const term = a.term ?? a.query ?? a.artist ?? a.name;
        if (!term) throw new Error("term required (artist name)");
        const results = await clients.lidarr.searchArtists(term);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: results.length,
              results: results.slice(0, 10).map(r => ({
                artistName: r.artistName ?? r.title,
                disambiguation: r.disambiguation,
                foreignArtistId: r.foreignArtistId,
                overview: r.overview ? (r.overview.substring(0, 200) + (r.overview.length > 200 ? '...' : '')) : undefined,
              })),
            }, null, 2),
          }],
        };
      }

      case "lidarr_get_queue": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        return jsonText(await getPaginatedQueue(clients.lidarr, args as { limit?: number; offset?: number }));
      }

      case "lidarr_get_albums": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const artistId = (args as { artistId: number }).artistId;
        const albums = await clients.lidarr.getAlbums(artistId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: albums.length,
              albums: albums.map(a => ({
                id: a.id,
                title: a.title,
                releaseDate: a.releaseDate,
                albumType: a.albumType,
                monitored: a.monitored,
                tracks: a.statistics ? `${a.statistics.trackFileCount}/${a.statistics.totalTrackCount}` : 'unknown',
                sizeOnDisk: formatBytes(a.statistics?.sizeOnDisk || 0),
                percentComplete: a.statistics?.percentOfTracks || 0,
                grabbed: a.grabbed,
              })),
            }, null, 2),
          }],
        };
      }

      case "lidarr_search_album": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const albumId = (args as { albumId: number }).albumId;
        const result = await clients.lidarr.searchAlbum(albumId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for album`,
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "lidarr_search_missing": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const artistId = (args as { artistId: number }).artistId;
        const result = await clients.lidarr.searchMissingAlbums(artistId);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Search triggered for missing albums`,
              commandId: result.id,
            }, null, 2),
          }],
        };
      }

      case "lidarr_get_calendar": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const days = (args as { days?: number })?.days || 30;
        const start = new Date().toISOString().split('T')[0];
        const end = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const calendar = await clients.lidarr.getCalendar(start, end);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: calendar.length,
              albums: calendar.map(a => ({
                id: a.id,
                title: a.title,
                artistId: a.artistId,
                releaseDate: a.releaseDate,
                albumType: a.albumType,
                monitored: a.monitored,
              })),
            }, null, 2),
          }],
        };
      }

      case "lidarr_add_artist": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { foreignArtistId, artistName, qualityProfileId, metadataProfileId, rootFolderPath, monitored, tags } = args as {
          foreignArtistId: string; artistName: string; qualityProfileId: number;
          metadataProfileId: number; rootFolderPath: string; monitored?: boolean; tags?: number[];
        };
        const added = await clients.lidarr.addArtist({
          foreignArtistId, artistName, qualityProfileId, metadataProfileId, rootFolderPath, monitored, tags: tags ?? [],
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              success: true,
              message: `Added "${added.artistName}" to Lidarr`,
              id: added.id,
              path: added.path,
              monitored: added.monitored,
            }, null, 2),
          }],
        };
      }

      case "lidarr_add_artists": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artists, qualityProfileId, metadataProfileId, monitored, monitorAlbums, monitorNewItems, searchForMissingAlbums, confirmed } = args as {
          artists: Array<{ foreignArtistId: string; artistName: string; path: string }>;
          qualityProfileId: number; metadataProfileId: number; monitored?: boolean; monitorAlbums?: string;
          monitorNewItems?: string; searchForMissingAlbums?: boolean; confirmed: boolean;
        };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves adding these artists");
        const have = new Map((await clients.lidarr.getArtists()).map(a => [a.foreignArtistId.toLowerCase(), a]));
        const added: unknown[] = [];
        const skipped: unknown[] = [];
        const failed: unknown[] = [];
        let remaining: string[] = [];
        let stoppedBecause: string | undefined;
        const deadline = Date.now() + 40_000;
        for (const [i, item] of artists.entries()) {
          const foreignArtistId = item.foreignArtistId.toLowerCase();
          const existing = have.get(foreignArtistId);
          if (existing) {
            skipped.push({ artistName: item.artistName, existingId: existing.id, existingPath: existing.path });
            continue;
          }
          if (Date.now() > deadline) {
            stoppedBecause = "time limit";
            remaining = artists.slice(i).map(a => a.artistName);
            break;
          }
          try {
            const artist = await clients.lidarr.addArtistAtPath({
              foreignArtistId, artistName: item.artistName, path: item.path, qualityProfileId, metadataProfileId,
              monitored: monitored ?? true,
              monitorAlbums: monitorAlbums ?? "existing",
              monitorNewItems: monitorNewItems ?? "none",
              searchForMissingAlbums: searchForMissingAlbums ?? false,
            });
            have.set(foreignArtistId, artist);
            added.push({ id: artist.id, artistName: artist.artistName, path: artist.path });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/429|TooManyRequests/i.test(message)) {
              stoppedBecause = "rate limit (429)";
              remaining = artists.slice(i).map(a => a.artistName);
              break;
            }
            failed.push({ artistName: item.artistName, error: message.slice(0, 300) });
          }
        }
        return jsonText({ addedCount: added.length, added, skipped, failed, ...(stoppedBecause ? { stoppedBecause, remaining } : {}) });
      }

      case "lidarr_get_metadata_profiles": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const profiles = await clients.lidarr.getMetadataProfiles();
        return {
          content: [{
            type: "text",
            text: JSON.stringify(profiles.map(p => ({ id: p.id, name: p.name })), null, 2),
          }],
        };
      }

      case "lidarr_get_album_editions": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumId } = args as { albumId: number };
        const album = await clients.lidarr.getAlbumById(albumId);
        const releases = (album.releases ?? []) as unknown as LidarrAlbumRelease[];
        return jsonText({
          album: { id: album.id, title: album.title, monitored: album.monitored, anyReleaseOk: album.anyReleaseOk },
          count: releases.length,
          editions: releases.map(summarizeEdition),
        });
      }

      case "lidarr_set_album_edition": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumId, releaseId, anyReleaseOk = false, confirmed } = args as { albumId: number; releaseId: number; anyReleaseOk?: boolean; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the edition change");
        const { before, after } = await clients.lidarr.setAlbumEdition(albumId, releaseId, anyReleaseOk);
        if (after?.id !== releaseId) return textError("Lidarr did not select that edition; check lidarr_get_album_editions");
        return jsonText({ albumId, anyReleaseOk, before: before && summarizeEdition(before), after: summarizeEdition(after) });
      }

      case "lidarr_set_album_monitoring": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumIds, monitored, confirmed } = args as { albumIds: number[]; monitored: boolean; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the monitoring change");
        const albums = await clients.lidarr.setAlbumsMonitored(albumIds, monitored);
        return jsonText({ albums: albums.map(a => ({ id: a.id, title: a.title, monitored: a.monitored })) });
      }

      case "lidarr_set_artist_monitoring": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, monitored, monitorNewItems, confirmed } = args as { artistId: number; monitored?: boolean; monitorNewItems?: string; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the monitoring change");
        if (monitored === undefined && monitorNewItems === undefined) return textError("Give monitored, monitorNewItems or both");
        const artist = await clients.lidarr.setArtistMonitoring(artistId, {
          ...(monitored !== undefined ? { monitored } : {}),
          ...(monitorNewItems !== undefined ? { monitorNewItems } : {}),
        }) as Artist & { monitorNewItems?: string };
        return jsonText({ id: artist.id, artistName: artist.artistName, monitored: artist.monitored, monitorNewItems: artist.monitorNewItems });
      }

      case "lidarr_get_album_tracks": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumId, releaseId } = (args ?? {}) as { albumId?: number; releaseId?: number };
        if (!albumId && !releaseId) return textError("albumId or releaseId is required");
        const tracks = await clients.lidarr.getTracks({ albumId, albumReleaseId: releaseId });
        return jsonText({
          count: tracks.length,
          withFiles: tracks.filter(t => t.hasFile).length,
          tracks: tracks
            .sort((a, b) => (a.mediumNumber ?? 0) - (b.mediumNumber ?? 0) || (a.absoluteTrackNumber ?? 0) - (b.absoluteTrackNumber ?? 0))
            .map(t => ({ id: t.id, disc: t.mediumNumber, number: t.trackNumber, title: t.title, seconds: Math.round((t.duration ?? 0) / 1000), hasFile: t.hasFile === true })),
        });
      }

      case "lidarr_search_releases": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumId, limit = 40 } = args as { albumId: number; limit?: number };
        const releases = await clients.lidarr.searchReleases(albumId);
        return jsonText({
          count: releases.length,
          approved: releases.filter(r => !r.rejected).length,
          releases: releases.slice(0, limit).map(r => ({
            title: r.title,
            quality: r.quality?.quality?.name,
            size: formatBytes(r.size || 0),
            indexer: r.indexer,
            indexerId: r.indexerId,
            protocol: r.protocol,
            seeders: r.seeders,
            ageDays: r.age,
            rejected: r.rejected === true,
            rejections: r.rejections ?? [],
            guid: r.guid,
          })),
          truncated: releases.length > limit,
        });
      }

      case "lidarr_grab_release": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { albumId, indexerId, guid, acknowledgedRejections = [], confirmed } = args as { albumId: number; indexerId: number; guid: string; acknowledgedRejections?: string[]; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves this download");
        const release = await clients.lidarr.grabRelease(albumId, indexerId, guid, acknowledgedRejections);
        return jsonText({ submitted: true, title: release.title, quality: release.quality?.quality?.name, indexer: release.indexer, nextStep: "Check lidarr_get_queue." });
      }

      case "lidarr_get_manual_import_candidates": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { folder, artistId } = args as { folder: string; artistId?: number };
        const candidates = await clients.lidarr.getManualImportCandidates(folder, artistId);
        return jsonText({
          count: candidates.length,
          files: candidates.map(c => ({
            path: c.path,
            size: formatBytes(c.size || 0),
            quality: c.quality?.quality?.name,
            album: c.album ? { id: c.album.id, title: c.album.title, releaseId: c.albumReleaseId } : undefined,
            tracks: (c.tracks ?? []).map(t => ({ id: t.id, title: t.title })),
            rejections: (c.rejections ?? []).map(r => r.reason),
          })),
        });
      }

      case "lidarr_manual_import": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { folder, artistId, albumId, releaseId, files, importMode = "copy", replaceExistingFiles = false, confirmed } = args as {
          folder: string; artistId: number; albumId: number; releaseId: number; files: Array<{ path: string; trackIds: number[] }>;
          importMode?: "copy" | "move"; replaceExistingFiles?: boolean; confirmed: boolean;
        };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the import");
        const command = await clients.lidarr.manualImport({ folder, artistId, albumId, albumReleaseId: releaseId, files, importMode, replaceExistingFiles });
        return jsonText({
          submitted: true,
          fileCount: files.length,
          importMode,
          command: summarizeLidarrCommand(command),
          nextStep: "Check lidarr_get_command, then lidarr_get_album_tracks to confirm the files.",
        });
      }

      case "lidarr_refresh_artist": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId } = args as { artistId: number };
        const artist = await clients.lidarr.getArtistById(artistId);
        const command = await clients.lidarr.refreshArtist(artistId);
        return jsonText({
          submitted: true,
          artist: { id: artist.id, artistName: artist.artistName },
          command: summarizeLidarrCommand(command),
          nextStep: "Check lidarr_get_command until status is completed.",
        });
      }

      case "lidarr_rescan_folders": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { folders } = (args ?? {}) as { folders?: string[] };
        const command = await clients.lidarr.rescanFolders(folders);
        return jsonText({
          submitted: true,
          folders: folders && folders.length > 0 ? folders : "all root folders",
          command: summarizeLidarrCommand(command),
          nextStep: "Check lidarr_get_command until status is completed.",
        });
      }

      case "lidarr_get_command": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { commandId } = args as { commandId: number };
        return jsonText(summarizeLidarrCommand(await clients.lidarr.getCommand(commandId)));
      }

      case "lidarr_get_track_files": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, albumId, limit = 200 } = (args ?? {}) as { artistId?: number; albumId?: number; limit?: number };
        if (!artistId && !albumId) return textError("artistId or albumId is required");
        const files = await clients.lidarr.getTrackFiles({ artistId, albumId });
        const folders = new Map<string, { files: number; bytes: number }>();
        for (const f of files) {
          const folder = f.path.slice(0, f.path.lastIndexOf('/'));
          const entry = folders.get(folder) ?? { files: 0, bytes: 0 };
          entry.files += 1;
          entry.bytes += f.size || 0;
          folders.set(folder, entry);
        }
        return jsonText({
          count: files.length,
          totalSize: formatBytes(files.reduce((sum, f) => sum + (f.size || 0), 0)),
          folders: [...folders.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([path, v]) => ({ path, files: v.files, size: formatBytes(v.bytes) })),
          files: files.slice(0, limit).map(f => ({
            id: f.id,
            albumId: f.albumId,
            path: f.path,
            size: formatBytes(f.size || 0),
            quality: f.quality?.quality?.name,
          })),
          truncated: files.length > limit,
        });
      }

      case "lidarr_browse_folder": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { path, includeFiles = false } = args as { path: string; includeFiles?: boolean };
        const listing = await clients.lidarr.browseFolder(path, includeFiles);
        const directories = (listing.directories ?? []).map(d => d.name);
        const files = (listing.files ?? []).map(f => ({ name: f.name, size: formatBytes(f.size || 0) }));
        return jsonText({
          path,
          parent: listing.parent,
          directoryCount: directories.length,
          directories,
          ...(includeFiles ? { fileCount: files.length, files } : {}),
        });
      }

      case "lidarr_get_rename_preview": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, albumId } = args as { artistId: number; albumId?: number };
        const preview = await clients.lidarr.getRenamePreview(artistId, albumId);
        return jsonText({
          count: preview.length,
          files: preview.map(p => ({ trackFileId: p.trackFileId, albumId: p.albumId, existingPath: p.existingPath, newPath: p.newPath })),
        });
      }

      case "lidarr_rename_files": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, albumId, confirmed } = args as { artistId: number; albumId?: number; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the rename (check lidarr_get_rename_preview first)");
        const { command, files } = await clients.lidarr.renameFiles(artistId, albumId);
        if (!command) return jsonText({ submitted: false, message: "Nothing to rename; files already match the naming settings." });
        return jsonText({
          submitted: true,
          fileCount: files.length,
          command: summarizeLidarrCommand(command),
          nextStep: "Check lidarr_get_command, then lidarr_get_track_files to confirm the new paths. Old folders that held artwork may remain (check with lidarr_browse_folder).",
        });
      }

      case "lidarr_get_artist_genres": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { onlyWithGenres = false } = (args ?? {}) as { onlyWithGenres?: boolean };
        const artists = await clients.lidarr.getArtists();
        const rows = artists
          .map(a => ({ id: a.id, name: a.artistName, mbid: a.foreignArtistId, genres: a.genres ?? [] }))
          .filter(a => !onlyWithGenres || a.genres.length > 0);
        return jsonText({
          count: rows.length,
          withGenres: rows.filter(r => r.genres.length > 0).length,
          artists: rows,
        });
      }

      case "lidarr_get_retag_preview": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, albumId, limit = 50 } = args as { artistId: number; albumId?: number; limit?: number };
        const preview = await clients.lidarr.getRetagPreview(artistId, albumId);
        const fieldCounts: Record<string, number> = {};
        const albumChanges = new Map<string, number>();
        for (const p of preview) {
          for (const c of p.changes ?? []) {
            fieldCounts[c.field] = (fieldCounts[c.field] ?? 0) + 1;
            if (/^album$/i.test(c.field)) {
              const key = `${c.oldValue ?? ''} → ${c.newValue ?? ''}`;
              albumChanges.set(key, (albumChanges.get(key) ?? 0) + 1);
            }
          }
        }
        return jsonText({
          fileCount: preview.length,
          fieldCounts,
          albumTitleChanges: [...albumChanges.entries()].map(([change, files]) => ({ change, files })),
          files: preview.slice(0, limit).map(p => ({ trackFileId: p.trackFileId, albumId: p.albumId, path: p.path, changes: p.changes })),
          truncated: preview.length > limit,
        });
      }

      case "lidarr_retag_files": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { artistId, albumId, confirmed } = args as { artistId: number; albumId?: number; confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the retag (check lidarr_get_retag_preview first)");
        const { command, files } = await clients.lidarr.retagFiles(artistId, albumId);
        if (!command) return jsonText({ submitted: false, message: "Nothing to retag; tags already match Lidarr's data." });
        return jsonText({
          submitted: true,
          fileCount: files.length,
          command: summarizeLidarrCommand(command),
          nextStep: "Check lidarr_get_command, then rescan the music library in Plex so it reads the new tags.",
        });
      }

      case "lidarr_get_tagging_settings": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const s = await clients.lidarr.getTaggingSettings();
        return jsonText({ writeAudioTags: s.writeAudioTags, scrubAudioTags: s.scrubAudioTags, metadataSource: s.metadataSource });
      }

      case "lidarr_update_naming": {
        if (!clients.lidarr) throw new Error("Lidarr not configured");
        const { confirmed, ...rest } = (args ?? {}) as unknown as LidarrNamingChanges & { confirmed: boolean };
        if (confirmed !== true) return textError("Set confirmed: true after the user approves the naming change");
        const allowed: Array<keyof LidarrNamingChanges> = ["standardTrackFormat", "multiDiscTrackFormat", "artistFolderFormat", "renameTracks", "replaceIllegalCharacters", "colonReplacementFormat"];
        const changes: LidarrNamingChanges = {};
        for (const key of allowed) {
          if (rest[key] !== undefined) (changes as Record<string, unknown>)[key] = rest[key];
        }
        for (const key of ["standardTrackFormat", "multiDiscTrackFormat", "artistFolderFormat"] as const) {
          const value = changes[key];
          if (value !== undefined && (!value.trim() || value.length > 500)) return textError(`${key} must be a non-empty pattern under 500 characters`);
        }
        if (Object.keys(changes).length === 0) return textError("Give at least one naming field to change");
        const { before, after } = await clients.lidarr.updateNamingConfig(changes);
        const pick = (n: Record<string, unknown>) => Object.fromEntries(allowed.map(k => [k, n[k]]));
        return jsonText({ updated: true, before: pick(before as unknown as Record<string, unknown>), after: pick(after as unknown as Record<string, unknown>) });
      }

      // Prowlarr handlers
      case "prowlarr_get_indexers": {
        if (!clients.prowlarr) throw new Error("Prowlarr not configured");
        const indexers = await clients.prowlarr.getIndexers();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: indexers.length,
              indexers: indexers.map(i => ({
                id: i.id,
                name: i.name,
                protocol: i.protocol,
                enableRss: i.enableRss,
                enableAutomaticSearch: i.enableAutomaticSearch,
                enableInteractiveSearch: i.enableInteractiveSearch,
                priority: i.priority,
              })),
            }, null, 2),
          }],
        };
      }

      case "prowlarr_search": {
        if (!clients.prowlarr) throw new Error("Prowlarr not configured");
        const query = (args as { query: string }).query;
        const results = await clients.prowlarr.search(query);
        return {
          content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
        };
      }

      case "prowlarr_test_indexers": {
        if (!clients.prowlarr) throw new Error("Prowlarr not configured");
        const results = await clients.prowlarr.testAllIndexers();
        const indexers = await clients.prowlarr.getIndexers();
        const indexerMap = new Map(indexers.map(i => [i.id, i.name]));
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: results.length,
              indexers: results.map(r => ({
                id: r.id,
                name: indexerMap.get(r.id) || 'Unknown',
                isValid: r.isValid,
                errors: r.validationFailures.map(f => f.errorMessage),
              })),
              healthy: results.filter(r => r.isValid).length,
              failed: results.filter(r => !r.isValid).length,
            }, null, 2),
          }],
        };
      }

      case "prowlarr_get_stats": {
        if (!clients.prowlarr) throw new Error("Prowlarr not configured");
        const stats = await clients.prowlarr.getIndexerStats();
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              count: stats.indexers.length,
              indexers: stats.indexers.map(s => ({
                name: s.indexerName,
                queries: s.numberOfQueries,
                grabs: s.numberOfGrabs,
                failedQueries: s.numberOfFailedQueries,
                failedGrabs: s.numberOfFailedGrabs,
                avgResponseTime: s.averageResponseTime + 'ms',
              })),
              totals: {
                queries: stats.indexers.reduce((sum, s) => sum + s.numberOfQueries, 0),
                grabs: stats.indexers.reduce((sum, s) => sum + s.numberOfGrabs, 0),
                failedQueries: stats.indexers.reduce((sum, s) => sum + s.numberOfFailedQueries, 0),
                failedGrabs: stats.indexers.reduce((sum, s) => sum + s.numberOfFailedGrabs, 0),
              },
            }, null, 2),
          }],
        };
      }

      // Cross-service search
      case "arr_search_all": {
        const term = (args as { term: string }).term;
        const results: Record<string, unknown> = {};

        if (clients.sonarr) {
          try {
            const sonarrResults = await clients.sonarr.searchSeries(term);
            results.sonarr = { count: sonarrResults.length, results: sonarrResults.slice(0, 5) };
          } catch (e) {
            results.sonarr = { error: errorText(e) };
          }
        }

        if (clients.radarr) {
          try {
            const radarrResults = await clients.radarr.searchMovies(term);
            results.radarr = { count: radarrResults.length, results: radarrResults.slice(0, 5) };
          } catch (e) {
            results.radarr = { error: errorText(e) };
          }
        }

        if (clients.lidarr) {
          try {
            const lidarrResults = await clients.lidarr.searchArtists(term);
            results.lidarr = { count: lidarrResults.length, results: lidarrResults.slice(0, 5) };
          } catch (e) {
            results.lidarr = { error: errorText(e) };
          }
        }

        return {
          content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
        };
      }

      // TRaSH Guides handlers
      case "trash_list_profiles": {
        const service = (args as { service: TrashService }).service;
        const profiles = await trashClient.listProfiles(service);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              service,
              count: profiles.length,
              profiles: profiles.map(p => ({
                name: p.name,
                description: p.description?.replace(/<br>/g, ' ') || 'No description',
              })),
              usage: "Use trash_get_profile to see full details for a specific profile",
            }, null, 2),
          }],
        };
      }

      case "trash_get_profile": {
        const { service, profile: profileName } = args as { service: TrashService; profile: string };
        const profile = await trashClient.getProfile(service, profileName);
        if (!profile) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                error: `Profile '${profileName}' not found for ${service}`,
                hint: "Use trash_list_profiles to see available profiles",
              }, null, 2),
            }],
            isError: true,
          };
        }
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              name: profile.name,
              description: profile.trash_description?.replace(/<br>/g, '\n'),
              trash_id: profile.trash_id,
              upgradeAllowed: profile.upgradeAllowed,
              cutoff: profile.cutoff,
              minFormatScore: profile.minFormatScore,
              cutoffFormatScore: profile.cutoffFormatScore,
              language: profile.language,
              qualities: profile.items.map(i => ({
                name: i.name,
                allowed: i.allowed,
                items: i.items,
              })),
              customFormats: Object.entries(profile.formatItems || {}).map(([name, trashId]) => ({
                name,
                trash_id: trashId,
              })),
            }, null, 2),
          }],
        };
      }

      case "trash_list_custom_formats": {
        const { service, category } = args as { service: TrashService; category?: string };
        const formats = await trashClient.listCustomFormats(service, category);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              service,
              category: category || 'all',
              count: formats.length,
              formats: formats.slice(0, 50).map(f => ({
                name: f.name,
                categories: f.categories,
                defaultScore: f.defaultScore,
              })),
              note: formats.length > 50 ? `Showing first 50 of ${formats.length}. Use category filter to narrow results.` : undefined,
              availableCategories: ['hdr', 'audio', 'resolution', 'source', 'streaming', 'anime', 'unwanted', 'release', 'language'],
            }, null, 2),
          }],
        };
      }

      case "trash_get_naming": {
        const { service, mediaServer } = args as { service: TrashService; mediaServer: string };
        const naming = await trashClient.getNaming(service);
        if (!naming) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: `Could not fetch naming conventions for ${service}` }, null, 2),
            }],
            isError: true,
          };
        }

        // Map media server to naming key
        const serverMap: Record<string, { folder: string; file: string }> = {
          plex: { folder: 'plex-imdb', file: 'plex-imdb' },
          emby: { folder: 'emby-imdb', file: 'emby-imdb' },
          jellyfin: { folder: 'jellyfin-imdb', file: 'jellyfin-imdb' },
          standard: { folder: 'default', file: 'standard' },
        };

        const keys = serverMap[mediaServer] || serverMap.standard;

        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              service,
              mediaServer,
              recommended: {
                folder: naming.folder[keys.folder] || naming.folder.default,
                file: naming.file[keys.file] || naming.file.standard,
                ...(naming.season && { season: naming.season[keys.folder] || naming.season.default }),
                ...(naming.series && { series: naming.series[keys.folder] || naming.series.default }),
              },
              allFolderOptions: Object.keys(naming.folder),
              allFileOptions: Object.keys(naming.file),
            }, null, 2),
          }],
        };
      }

      case "trash_get_quality_sizes": {
        const { service, type } = args as { service: TrashService; type?: string };
        const sizes = await trashClient.getQualitySizes(service, type);
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              service,
              type: type || 'all',
              profiles: sizes.map(s => ({
                type: s.type,
                qualities: s.qualities.map(q => ({
                  quality: q.quality,
                  min: q.min + ' MB/min',
                  preferred: q.preferred === 1999 ? 'unlimited' : q.preferred + ' MB/min',
                  max: q.max === 2000 ? 'unlimited' : q.max + ' MB/min',
                })),
              })),
            }, null, 2),
          }],
        };
      }

      case "trash_compare_profile": {
        const { service, profileId, trashProfile } = args as {
          service: TrashService;
          profileId: number;
          trashProfile: string;
        };

        // Get client
        const client = service === 'radarr' ? clients.radarr : clients.sonarr;
        if (!client) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: `${service} not configured. Cannot compare profiles.` }, null, 2),
            }],
            isError: true,
          };
        }

        // Fetch both profiles
        const [userProfiles, trashProfileData] = await Promise.all([
          client.getQualityProfiles(),
          trashClient.getProfile(service, trashProfile),
        ]);

        const userProfile = userProfiles.find(p => p.id === profileId);
        if (!userProfile) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                error: `Profile ID ${profileId} not found`,
                availableProfiles: userProfiles.map(p => ({ id: p.id, name: p.name })),
              }, null, 2),
            }],
            isError: true,
          };
        }

        if (!trashProfileData) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                error: `TRaSH profile '${trashProfile}' not found`,
                hint: "Use trash_list_profiles to see available profiles",
              }, null, 2),
            }],
            isError: true,
          };
        }

        // Compare qualities
        const userQualities = new Set<string>(
          userProfile.items
            .filter(i => i.allowed)
            .map(i => i.quality?.name || i.name)
            .filter((n): n is string => n !== undefined)
        );
        const trashQualities = new Set<string>(
          trashProfileData.items
            .filter(i => i.allowed)
            .map(i => i.name)
        );

        const qualityComparison = {
          matching: [...userQualities].filter(q => trashQualities.has(q)),
          missingFromYours: [...trashQualities].filter(q => !userQualities.has(q)),
          extraInYours: [...userQualities].filter(q => !trashQualities.has(q)),
        };

        // Compare custom formats
        const userCFNames = new Set(
          (userProfile.formatItems || [])
            .filter(f => f.score !== 0)
            .map(f => f.name)
        );
        const trashCFNames = new Set(Object.keys(trashProfileData.formatItems || {}));

        const cfComparison = {
          matching: [...userCFNames].filter(cf => trashCFNames.has(cf)),
          missingFromYours: [...trashCFNames].filter(cf => !userCFNames.has(cf)),
          extraInYours: [...userCFNames].filter(cf => !trashCFNames.has(cf)),
        };

        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              yourProfile: {
                name: userProfile.name,
                id: userProfile.id,
                upgradeAllowed: userProfile.upgradeAllowed,
                cutoff: userProfile.cutoff,
              },
              trashProfile: {
                name: trashProfileData.name,
                upgradeAllowed: trashProfileData.upgradeAllowed,
                cutoff: trashProfileData.cutoff,
              },
              qualityComparison,
              customFormatComparison: cfComparison,
              recommendations: [
                ...(qualityComparison.missingFromYours.length > 0
                  ? [`Enable these qualities: ${qualityComparison.missingFromYours.join(', ')}`]
                  : []),
                ...(cfComparison.missingFromYours.length > 0
                  ? [`Add these custom formats: ${cfComparison.missingFromYours.slice(0, 5).join(', ')}${cfComparison.missingFromYours.length > 5 ? ` and ${cfComparison.missingFromYours.length - 5} more` : ''}`]
                  : []),
                ...(userProfile.upgradeAllowed !== trashProfileData.upgradeAllowed
                  ? [`Set upgradeAllowed to ${trashProfileData.upgradeAllowed}`]
                  : []),
              ],
            }, null, 2),
          }],
        };
      }

      case "trash_compare_naming": {
        const { service, mediaServer } = args as { service: TrashService; mediaServer: string };

        // Get client
        const client = service === 'radarr' ? clients.radarr : clients.sonarr;
        if (!client) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: `${service} not configured. Cannot compare naming.` }, null, 2),
            }],
            isError: true,
          };
        }

        // Fetch both
        const [userNaming, trashNaming] = await Promise.all([
          client.getNamingConfig(),
          trashClient.getNaming(service),
        ]);

        if (!trashNaming) {
          return {
            content: [{
              type: "text",
              text: JSON.stringify({ error: `Could not fetch TRaSH naming for ${service}` }, null, 2),
            }],
            isError: true,
          };
        }

        // Map media server to naming key
        const serverMap: Record<string, { folder: string; file: string }> = {
          plex: { folder: 'plex-imdb', file: 'plex-imdb' },
          emby: { folder: 'emby-imdb', file: 'emby-imdb' },
          jellyfin: { folder: 'jellyfin-imdb', file: 'jellyfin-imdb' },
          standard: { folder: 'default', file: 'standard' },
        };

        const keys = serverMap[mediaServer] || serverMap.standard;
        const recommendedFolder = trashNaming.folder[keys.folder] || trashNaming.folder.default;
        const recommendedFile = trashNaming.file[keys.file] || trashNaming.file.standard;

        // Extract user's current naming (field names vary by service)
        const namingRecord = userNaming as unknown as Record<string, unknown>;
        const userFolder = namingRecord.movieFolderFormat ||
          namingRecord.seriesFolderFormat ||
          namingRecord.standardMovieFormat;
        const userFile = namingRecord.standardMovieFormat ||
          namingRecord.standardEpisodeFormat;

        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              mediaServer,
              yourNaming: {
                folder: userFolder,
                file: userFile,
              },
              trashRecommended: {
                folder: recommendedFolder,
                file: recommendedFile,
              },
              folderMatch: userFolder === recommendedFolder,
              fileMatch: userFile === recommendedFile,
              recommendations: [
                ...(userFolder !== recommendedFolder ? [`Update folder format to: ${recommendedFolder}`] : []),
                ...(userFile !== recommendedFile ? [`Update file format to: ${recommendedFile}`] : []),
              ],
            }, null, 2),
          }],
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const rawMessage = errorText(error);
    const newTools = ["radarr_get_manual_import_candidates", "radarr_manual_import", "radarr_get_command", "sonarr_grab_release", "radarr_grab_release", "sonarr_get_episode_files", "radarr_get_movie_files", "sonarr_get_episode_releases", "radarr_get_movie_releases"];
    const errorMessage = newTools.includes(name) && !(error instanceof ArrValidationError || error instanceof ToolArgumentError)
      ? 'Service request failed; check the service logs and current state before retrying' : rawMessage;
    return {
      content: [{ type: "text", text: `Error: ${errorMessage}` }],
      isError: true,
    };
  }
});
}

// Helper function to format bytes
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

async function startHttpServer() {
  const httpServer = createServer(async (req, res) => {
    if (!req.url) {
      res.statusCode = 400;
      res.end("Missing URL");
      return;
    }

    const requestUrl = new URL(req.url, `http://${req.headers.host || `${HTTP_HOST}:${HTTP_PORT}`}`);

    if (requestUrl.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        version: SERVER_VERSION,
        transport: "http",
        configuredServices: configuredServices.map((service) => service.name),
      }));
      return;
    }

    if (requestUrl.pathname !== HTTP_PATH) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }

    // Stateless HTTP: a fresh server + transport per request, with no session
    // id issued (sessionIdGenerator: undefined). This lets MCP clients that do
    // not echo the Mcp-Session-Id header back — e.g. Claude Code — work. Using a
    // new server per request means requests are no longer serialized through a
    // single shared server, so a long-lived GET (SSE) stream can stay open
    // without blocking other requests. The previous shared-server + serialized
    // queue deadlocked the moment a streamable client (e.g. a gateway/proxy)
    // opened its GET stream — that request never completes, so every later
    // request hung behind it.
    const requestServer = buildServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      void transport.close();
      void requestServer.close();
    });
    try {
      await requestServer.connect(transport);
      await transport.handleRequest(req, res);
    } catch (error) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : String(error));
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(HTTP_PORT, HTTP_HOST, () => resolve());
  });

  console.error(`*arr MCP server running over HTTP at http://${HTTP_HOST}:${HTTP_PORT}${HTTP_PATH}`);
}

// Start the server
async function main() {
  if (TRANSPORT_MODE === "http") {
    await startHttpServer();
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`*arr MCP server running over stdio - configured services: ${configuredServices.map(s => s.name).join(', ') || 'none (TRaSH-only mode)'}`);
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
