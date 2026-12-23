/**
 * *arr Suite API Client
 *
 * All *arr applications (Sonarr, Radarr, Lidarr, Prowlarr) use
 * the same REST API pattern with X-Api-Key header authentication.
 */

import { pathId } from "./security.js";

export type ArrService = 'sonarr' | 'radarr' | 'lidarr' | 'prowlarr';

export interface ArrConfig {
  url: string;
  apiKey: string;
}

export interface SystemStatus {
  appName: string;
  version: string;
  buildTime: string;
  isDebug: boolean;
  isProduction: boolean;
  isAdmin: boolean;
  isUserInteractive: boolean;
  startupPath: string;
  appData: string;
  osName: string;
  isDocker: boolean;
  isLinux: boolean;
  isOsx: boolean;
  isWindows: boolean;
}

export interface QueueItem {
  id: number;
  title: string;
  status: string;
  trackedDownloadStatus: string;
  trackedDownloadState: string;
  statusMessages: Array<{ title: string; messages: string[] }>;
  downloadId: string;
  protocol: string;
  downloadClient: string;
  outputPath: string;
  sizeleft: number;
  size: number;
  timeleft: string;
  estimatedCompletionTime: string;
}

export interface Series {
  id: number;
  title: string;
  sortTitle: string;
  status: string;
  overview: string;
  network: string;
  airTime: string;
  images: Array<{ coverType: string; url: string }>;
  seasons: Array<{ seasonNumber: number; monitored: boolean }>;
  year: number;
  path: string;
  qualityProfileId: number;
  seasonFolder: boolean;
  monitored: boolean;
  runtime: number;
  tvdbId: number;
  tvRageId: number;
  tvMazeId: number;
  firstAired: string;
  seriesType: string;
  cleanTitle: string;
  imdbId: string;
  titleSlug: string;
  genres: string[];
  tags: number[];
  added: string;
  ratings: { votes: number; value: number };
  statistics: {
    seasonCount: number;
    episodeFileCount: number;
    episodeCount: number;
    totalEpisodeCount: number;
    sizeOnDisk: number;
    percentOfEpisodes: number;
  };
}

export interface Episode {
  id: number;
  seriesId: number;
  tvdbId: number;
  episodeFileId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate: string;
  airDateUtc: string;
  overview: string;
  hasFile: boolean;
  monitored: boolean;
  absoluteEpisodeNumber: number;
  unverifiedSceneNumbering: boolean;
  episodeFile?: {
    id: number;
    relativePath: string;
    path: string;
    size: number;
    dateAdded: string;
    quality: { quality: { id: number; name: string } };
  };
}

export interface Movie {
  id: number;
  title: string;
  sortTitle: string;
  sizeOnDisk: number;
  status: string;
  overview: string;
  inCinemas: string;
  physicalRelease: string;
  digitalRelease: string;
  images: Array<{ coverType: string; url: string }>;
  website: string;
  year: number;
  hasFile: boolean;
  youTubeTrailerId: string;
  studio: string;
  path: string;
  qualityProfileId: number;
  monitored: boolean;
  minimumAvailability: string;
  isAvailable: boolean;
  folderName: string;
  runtime: number;
  cleanTitle: string;
  imdbId: string;
  tmdbId: number;
  titleSlug: string;
  genres: string[];
  tags: number[];
  added: string;
  ratings: Record<string, { votes: number; value: number; type: string }>;
  movieFile?: {
    id: number;
    relativePath: string;
    path: string;
    size: number;
    dateAdded: string;
    quality: { quality: { id: number; name: string; source?: string; resolution?: number } };
    mediaInfo?: {
      audioBitrate: number;
      audioChannels: number;
      audioCodec: string;
      audioLanguages: string;
      audioStreamCount: number;
      videoBitDepth: number;
      videoBitrate: number;
      videoCodec: string;
      videoDynamicRange: string;
      videoDynamicRangeType: string;
      videoFps: number;
      resolution: string;
      runTime: string;
      scanType: string;
      subtitles: string;
    };
  };
}

export interface Album {
  id: number;
  title: string;
  disambiguation: string;
  overview: string;
  artistId: number;
  foreignAlbumId: string;
  monitored: boolean;
  anyReleaseOk: boolean;
  profileId: number;
  duration: number;
  albumType: string;
  genres: string[];
  images: Array<{ coverType: string; url: string }>;
  links: Array<{ url: string; name: string }>;
  statistics?: {
    trackFileCount: number;
    trackCount: number;
    totalTrackCount: number;
    sizeOnDisk: number;
    percentOfTracks: number;
  };
  releaseDate: string;
  releases: Array<{
    id: number;
    albumId: number;
    foreignReleaseId: string;
    title: string;
    status: string;
    duration: number;
    trackCount: number;
    monitored: boolean;
  }>;
  grabbed: boolean;
}

export interface Artist {
  id: number;
  artistName: string;
  sortName: string;
  status: string;
  overview: string;
  artistType: string;
  disambiguation: string;
  links: Array<{ url: string; name: string }>;
  images: Array<{ coverType: string; url: string }>;
  path: string;
  qualityProfileId: number;
  metadataProfileId: number;
  monitored: boolean;
  monitorNewItems: string;
  genres: string[];
  cleanName: string;
  foreignArtistId: string;
  tags: number[];
  added: string;
  ratings: { votes: number; value: number };
  statistics: {
    albumCount: number;
    trackFileCount: number;
    trackCount: number;
    totalTrackCount: number;
    sizeOnDisk: number;
    percentOfTracks: number;
  };
}

export interface Indexer {
  id: number;
  name: string;
  enableRss: boolean;
  enableAutomaticSearch: boolean;
  enableInteractiveSearch: boolean;
  protocol: string;
  priority: number;
  added: string;
}

// Configuration interfaces
export interface QualityProfile {
  id: number;
  name: string;
  upgradeAllowed: boolean;
  cutoff: number;
  items: Array<{
    id?: number;
    name?: string;
    quality?: { id: number; name: string; source: string; resolution: number };
    items?: Array<{ quality: { id: number; name: string }; allowed?: boolean }>;
    allowed: boolean;
  }>;
  minFormatScore: number;
  cutoffFormatScore: number;
  formatItems: Array<{
    format: number;
    name: string;
    score: number;
  }>;
}

export interface QualityDefinition {
  id: number;
  quality: {
    id: number;
    name: string;
    source: string;
    resolution: number;
  };
  title: string;
  weight: number;
  minSize: number;
  maxSize: number;
  preferredSize: number;
}

export interface DownloadClient {
  id: number;
  name: string;
  implementation: string;
  implementationName: string;
  configContract: string;
  enable: boolean;
  protocol: string;
  priority: number;
  removeCompletedDownloads: boolean;
  removeFailedDownloads: boolean;
  fields: Array<{
    name: string;
    value: unknown;
  }>;
  tags: number[];
}

export interface NamingConfig {
  renameEpisodes?: boolean;
  replaceIllegalCharacters: boolean;
  colonReplacementFormat?: string;
  standardEpisodeFormat?: string;
  dailyEpisodeFormat?: string;
  animeEpisodeFormat?: string;
  seriesFolderFormat?: string;
  seasonFolderFormat?: string;
  specialsFolderFormat?: string;
  multiEpisodeStyle?: number;
  // Radarr
  renameMovies?: boolean;
  movieFolderFormat?: string;
  standardMovieFormat?: string;
  // Lidarr
  renameTracks?: boolean;
  artistFolderFormat?: string;
  albumFolderFormat?: string;
  trackFormat?: string;
}

export interface MediaManagementConfig {
  autoUnmonitorPreviouslyDownloadedEpisodes?: boolean;
  autoUnmonitorPreviouslyDownloadedMovies?: boolean;
  recycleBin: string;
  recycleBinCleanupDays: number;
  downloadPropersAndRepacks: string;
  createEmptySeriesFolders?: boolean;
  createEmptyMovieFolders?: boolean;
  deleteEmptyFolders: boolean;
  fileDate: string;
  rescanAfterRefresh: string;
  setPermissionsLinux: boolean;
  chmodFolder: string;
  chownGroup: string;
  episodeTitleRequired?: string;
  skipFreeSpaceCheckWhenImporting: boolean;
  minimumFreeSpaceWhenImporting: number;
  copyUsingHardlinks: boolean;
  importExtraFiles: boolean;
  extraFileExtensions: string;
  enableMediaInfo: boolean;
}

export interface HealthCheck {
  source: string;
  type: string;
  message: string;
  wikiUrl: string;
}

export interface Tag {
  id: number;
  label: string;
}

export interface RootFolder {
  id: number;
  path: string;
  accessible: boolean;
  freeSpace: number;
  unmappedFolders?: Array<{ name: string; path: string }>;
}

export interface MetadataProfile {
  id: number;
  name: string;
  minPopularity?: number;
  skipMissingDate: boolean;
  skipMissingIsbn: boolean;
  skipPartsAndSets: boolean;
  skipSeriesSecondary: boolean;
  allowedLanguages?: string;
  minPages?: number;
}

export interface SearchResult {
  title: string;
  sortTitle: string;
  status: string;
  overview: string;
  year: number;
  images: Array<{ coverType: string; url: string }>;
  remotePoster?: string;
  // Sonarr specific
  tvdbId?: number;
  // Radarr specific
  tmdbId?: number;
  imdbId?: string;
  // Lidarr specific
  foreignArtistId?: string;
  artistName?: string;
  disambiguation?: string;
}

export interface SonarrEpisodeFile {
  id: number;
  seriesId: number;
  seasonNumber: number;
  relativePath: string;
  size: number;
  sceneName?: string;
  releaseGroup?: string;
  quality?: { quality?: { name?: string; resolution?: number } };
  mediaInfo?: Record<string, unknown>;
}

export interface RadarrMovieFile {
  id: number; movieId: number; relativePath: string; size: number;
  sceneName?: string; releaseGroup?: string;
  quality?: { quality?: { name?: string; resolution?: number } };
  mediaInfo?: Record<string, unknown>;
}

export interface SonarrRelease {
  guid?: string;
  indexerId?: number;
  title?: string;
  size?: number;
  indexer?: string;
  protocol?: string;
  quality?: { quality?: { name?: string; resolution?: number } };
  languages?: Array<{ name?: string }>;
  rejected?: boolean;
  rejections?: string[];
  customFormatScore?: number;
  seeders?: number;
  leechers?: number;
  age?: number;
  downloadAllowed?: boolean;
}

export interface RadarrRelease extends SonarrRelease { }

export interface ManualImportCandidate {
  path: string;
  folderName?: string;
  size: number;
  movie?: { id: number };
  quality: { quality: { id: number };[key: string]: unknown };
  languages: Array<{ id: number; name: string }>;
  releaseGroup?: string;
  indexerFlags?: number;
  downloadId?: string;
  rejections?: Array<{ reason: string; type?: string }>;
}

export interface ManualImportSelection {
  path: string;
  movieId: number;
  expectedSizeBytes: number;
  acknowledgedRejections?: string[];
}

export interface ManualImportScope { folder?: string; downloadId?: string }

export class ArrValidationError extends Error {}

export interface QualityProfileChanges {
  upgradeAllowed?: boolean;
  upgradeUntil?: string;
  allowQualities?: string[];
  disallowQualities?: string[];
}

type ProfileItem = QualityProfile['items'][number];
const itemId = (item: ProfileItem) => item.quality?.id ?? item.id;
const itemName = (item: ProfileItem) => item.quality?.name ?? item.name ?? '';

/** Name of the quality or quality group a profile upgrades to. */
export function cutoffName(profile: QualityProfile): string | undefined {
  const item = profile.items.find(i => itemId(i) === profile.cutoff);
  return item && itemName(item);
}

/** Apply changes to a copy of a profile, leaving quality order and every other field alone. */
export function applyProfileChanges(profile: QualityProfile, changes: QualityProfileChanges): QualityProfile {
  const next = structuredClone(profile);
  const find = (name: string) => {
    const matches = next.items.filter(i => itemName(i).toLowerCase() === name.trim().toLowerCase());
    if (matches.length === 1) return matches[0];
    const group = next.items.find(i => i.items?.some(q => q.quality.name.toLowerCase() === name.trim().toLowerCase()));
    throw new ArrValidationError(group
      ? `"${name}" is part of the group "${itemName(group)}"; use the group name`
      : `"${name}" is not a quality in "${profile.name}". Available: ${next.items.map(itemName).join(', ')}`);
  };
  const allow = (changes.allowQualities ?? []).map(find);
  const disallow = (changes.disallowQualities ?? []).map(find);
  if (allow.some(i => disallow.includes(i))) throw new ArrValidationError('The same quality is in allowQualities and disallowQualities');
  for (const [items, allowed] of [[allow, true], [disallow, false]] as const) {
    for (const item of items) {
      item.allowed = allowed;
      for (const child of item.items ?? []) child.allowed = allowed;
    }
  }
  if (changes.upgradeAllowed !== undefined) next.upgradeAllowed = changes.upgradeAllowed;
  if (changes.upgradeUntil !== undefined) next.cutoff = itemId(find(changes.upgradeUntil)) as number;
  if (!next.items.some(i => i.allowed && itemId(i) === next.cutoff)) {
    throw new ArrValidationError(`Upgrade Until would be "${cutoffName(next) ?? next.cutoff}", which is not an allowed quality; allow it or choose another upgradeUntil`);
  }
  return next;
}

// Unknown rejection wording must be reviewed rather than treated as a preference.
function isPreferenceRejection(reason: string): boolean {
  return reason === "Not an upgrade" || reason === "Existing file meets cutoff" ||
    /^Existing file meets cutoff: (?:Remux|Bluray|WEBDL|WEBRip|HDTV)-(?:720p|1080p|2160p)$/.test(reason);
}

export class ArrClient {
  private config: ArrConfig;
  private serviceName: ArrService;
  protected apiVersion: string = 'v3';

  constructor(serviceName: ArrService, config: ArrConfig) {
    this.serviceName = serviceName;
    this.config = {
      url: config.url.replace(/\/$/, ''),
      apiKey: config.apiKey
    };
  }

  /**
   * Make an API request
   */
  protected async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = `${this.config.url}/api/${this.apiVersion}${endpoint}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Api-Key': this.config.apiKey,
      ...(options.headers as Record<string, string> || {}),
    };

    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`${this.serviceName} API error: ${response.status} ${response.statusText} - ${text}`);
    }

    return response.json() as Promise<T>;
  }

  /**
   * Get system status
   */
  async getStatus(): Promise<SystemStatus> {
    return this.request<SystemStatus>('/system/status');
  }

  /**
   * Get download queue
   */
  async getQueue(page = 1, pageSize = 100): Promise<{ records: QueueItem[]; totalRecords: number }> {
    const params = new URLSearchParams({
      includeUnknownSeriesItems: "true",
      includeUnknownMovieItems: "true",
      page: String(page),
      pageSize: String(pageSize),
    });
    return this.request<{ records: QueueItem[]; totalRecords: number }>(`/queue?${params.toString()}`);
  }

  /**
   * Get calendar items (upcoming releases)
   */
  async getCalendar(start?: string, end?: string): Promise<unknown[]> {
    const params = new URLSearchParams();
    if (start) params.append('start', start);
    if (end) params.append('end', end);
    const query = params.toString() ? `?${params.toString()}` : '';
    return this.request<unknown[]>(`/calendar${query}`);
  }

  /**
   * Get all root folders
   */
  async getRootFolders(): Promise<Array<{ id: number; path: string; freeSpace: number }>> {
    return this.request<Array<{ id: number; path: string; freeSpace: number }>>('/rootfolder');
  }

  /**
   * Test connection
   */
  async testConnection(): Promise<boolean> {
    try {
      await this.getStatus();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Get quality profiles
   */
  async getQualityProfiles(): Promise<QualityProfile[]> {
    return this.request<QualityProfile[]>('/qualityprofile');
  }

  /**
   * Change a quality profile (GET, modify, PUT), then read it back
   */
  async updateQualityProfile(profileId: number, changes: QualityProfileChanges): Promise<{ before: QualityProfile; after: QualityProfile }> {
    const endpoint = `/qualityprofile/${pathId(profileId)}`;
    const before = await this.request<QualityProfile>(endpoint);
    await this.request<unknown>(endpoint, { method: 'PUT', body: JSON.stringify(applyProfileChanges(before, changes)) });
    return { before, after: await this.request<QualityProfile>(endpoint) };
  }

  /**
   * Get monitored items whose file is below the profile's cutoff
   */
  async getCutoffUnmet<T>(page: number, pageSize: number): Promise<{ records: T[]; totalRecords: number }> {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), monitored: 'true' });
    if (this.serviceName === 'sonarr') {
      params.set('includeSeries', 'true');
      params.set('includeEpisodeFile', 'true');
    }
    return this.request<{ records: T[]; totalRecords: number }>(`/wanted/cutoff?${params.toString()}`);
  }

  /**
   * Get quality definitions (size limits)
   */
  async getQualityDefinitions(): Promise<QualityDefinition[]> {
    return this.request<QualityDefinition[]>('/qualitydefinition');
  }

  /**
   * Get download clients
   */
  async getDownloadClients(): Promise<DownloadClient[]> {
    return this.request<DownloadClient[]>('/downloadclient');
  }

  /**
   * Get naming configuration
   */
  async getNamingConfig(): Promise<NamingConfig> {
    return this.request<NamingConfig>('/config/naming');
  }

  /**
   * Get media management configuration
   */
  async getMediaManagement(): Promise<MediaManagementConfig> {
    return this.request<MediaManagementConfig>('/config/mediamanagement');
  }

  /**
   * Get health check issues
   */
  async getHealth(): Promise<HealthCheck[]> {
    return this.request<HealthCheck[]>('/health');
  }

  /**
   * Get all tags
   */
  async getTags(): Promise<Tag[]> {
    return this.request<Tag[]>('/tag');
  }

  /**
   * Get detailed root folders
   */
  async getRootFoldersDetailed(): Promise<RootFolder[]> {
    return this.request<RootFolder[]>('/rootfolder');
  }

  /**
   * Get indexers (per-app configuration, not Prowlarr)
   */
  async getIndexers(): Promise<Indexer[]> {
    return this.request<Indexer[]>('/indexer');
  }
}

// Service-specific clients

export class SonarrClient extends ArrClient {
  async grabEpisodeRelease(episodeId: number, indexerId: number, guid: string, acknowledgedRejections: string[] = []): Promise<unknown> {
    const releases = await this.request<Array<{ indexerId?: number; guid?: string; downloadAllowed?: boolean; rejected?: boolean; rejections?: string[] }>>(`/release?episodeId=${pathId(episodeId)}`);
    const matches = releases.filter(r => r.indexerId === indexerId && r.guid === guid);
    if (matches.length !== 1) throw new ArrValidationError("Selected release is missing or ambiguous; inspect current results");
    const release = matches[0];
    if (!release) throw new ArrValidationError("Selected release is no longer available for this episode");
    const reasons = release.rejections ?? [];
    if (!Array.isArray(reasons) || reasons.some(reason => typeof reason !== "string")) {
      throw new ArrValidationError("Release rejection metadata is invalid; inspect current results");
    }
    if ((release.rejected && reasons.length === 0) ||
      reasons.some(reason => !isPreferenceRejection(reason) || !acknowledgedRejections.includes(reason)) ||
      acknowledgedRejections.some(reason => !reasons.includes(reason))) {
      throw new ArrValidationError("Release rejections are substantive, unacknowledged, or changed; inspect current results");
    }
    if (release.downloadAllowed !== true) throw new ArrValidationError("Sonarr reports that this release cannot be downloaded");
    return this['request']<unknown>('/release', {
      method: 'POST',
      body: JSON.stringify({ guid, indexerId }),
    });
  }

  async getEpisodeReleases(episodeId: number): Promise<SonarrRelease[]> {
    return this['request']<SonarrRelease[]>(`/release?episodeId=${pathId(episodeId)}`);
  }

  async getEpisodeFiles(seriesId: number): Promise<SonarrEpisodeFile[]> {
    return this['request']<SonarrEpisodeFile[]>(`/episodefile?seriesId=${pathId(seriesId)}`);
  }

  constructor(config: ArrConfig) {
    super('sonarr', config);
  }

  /**
   * Get all series
   */
  async getSeries(): Promise<Series[]> {
    return this['request']<Series[]>('/series');
  }

  /**
   * Get a specific series
   */
  async getSeriesById(id: number): Promise<Series> {
    return this['request']<Series>(`/series/${pathId(id)}`);
  }

  /**
   * Update a series (PUT). Season flags carry over to that season's episodes.
   */
  async updateSeries(series: Series): Promise<Series> {
    return this['request']<Series>(`/series/${pathId(series.id)}`, { method: 'PUT', body: JSON.stringify(series) });
  }

  /**
   * Trigger a search for a whole season, which can find season packs
   */
  async searchSeason(seriesId: number, seasonNumber: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({ name: 'SeasonSearch', seriesId, seasonNumber }),
    });
  }

  /**
   * Search for series
   */
  async searchSeries(term: string): Promise<SearchResult[]> {
    return this['request']<SearchResult[]>(`/series/lookup?term=${encodeURIComponent(term)}`);
  }

  /**
   * Add a series
   */
  async addSeries(series: Partial<Series> & { tvdbId: number; rootFolderPath: string; qualityProfileId: number }): Promise<Series> {
    return this['request']<Series>('/series', {
      method: 'POST',
      body: JSON.stringify({
        ...series,
        monitored: series.monitored ?? true,
        seasonFolder: series.seasonFolder ?? true,
        addOptions: {
          searchForMissingEpisodes: true,
        },
      }),
    });
  }

  /**
   * Trigger a search for missing episodes
   */
  async searchMissing(seriesId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'SeriesSearch',
        seriesId,
      }),
    });
  }

  /**
   * Get episodes for a series, optionally filtered by season
   */
  async getEpisodes(seriesId: number, seasonNumber?: number): Promise<Episode[]> {
    let url = `/episode?seriesId=${pathId(seriesId)}`;
    if (seasonNumber !== undefined) {
      url += `&seasonNumber=${encodeURIComponent(seasonNumber)}`;
    }
    return this['request']<Episode[]>(url);
  }

  /**
   * Search for a specific episode
   */
  async searchEpisode(episodeIds: number[]): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'EpisodeSearch',
        episodeIds,
      }),
    });
  }

  /**
   * Trigger a refresh for a specific series
   */
  async refreshSeries(seriesId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'RefreshSeries',
        seriesId,
      }),
    });
  }
}

export class RadarrClient extends ArrClient {
  async getManualImportCandidates(scope: ManualImportScope): Promise<ManualImportCandidate[]> {
    if (!scope || (!scope.folder && !scope.downloadId)) {
      throw new ArrValidationError('Provide a folder or downloadId to inspect');
    }
    const params = new URLSearchParams({ filterExistingFiles: 'true' });
    for (const key of ['folder', 'downloadId'] as const) {
      if (scope[key] !== undefined) {
        if (typeof scope[key] !== 'string' || !scope[key]!.trim() || scope[key]!.length > 4096) {
          throw new ArrValidationError(`Invalid ${key}`);
        }
        params.set(key, scope[key]!);
      }
    }
    return this.request<ManualImportCandidate[]>(`/manualimport?${params}`);
  }

  async manualImport(scope: ManualImportScope, files: ManualImportSelection[], importMode: string, confirmed: boolean): Promise<unknown> {
    if (confirmed !== true) throw new ArrValidationError('Explicit confirmation is required for manual import');
    if (!['auto', 'copy', 'move'].includes(importMode)) throw new ArrValidationError('Invalid importMode');
    if (!Array.isArray(files) || files.length < 1 || files.length > 25) throw new ArrValidationError('Select 1 to 25 files');
    const paths = new Set<string>();
    const movieIds = new Set<number>();
    for (const file of files) {
      if (!file || typeof file.path !== 'string' || !file.path.trim() || file.path.length > 4096 || paths.has(file.path) || movieIds.has(file.movieId) ||
        !Number.isSafeInteger(file.movieId) || file.movieId <= 0 ||
        !Number.isSafeInteger(file.expectedSizeBytes) || file.expectedSizeBytes <= 0 ||
        (file.acknowledgedRejections !== undefined && (!Array.isArray(file.acknowledgedRejections) ||
          file.acknowledgedRejections.some(r => typeof r !== 'string')))) {
        throw new ArrValidationError('Invalid or duplicate file selection');
      }
      paths.add(file.path);
      movieIds.add(file.movieId);
    }
    // Re-scan immediately before submission; never accept caller-supplied quality or language claims.
    const candidates = await this.getManualImportCandidates(scope);
    const selected = files.map(file => {
      const matches = candidates.filter(c => c.path === file.path);
      if (matches.length !== 1) throw new ArrValidationError("Selected import path is missing or ambiguous; inspect candidates again");
      const candidate = matches[0];
      if (!candidate || candidate.movie?.id !== file.movieId || candidate.size !== file.expectedSizeBytes) {
        throw new ArrValidationError('Selected file changed or movie mapping is unresolved; inspect candidates again');
      }
      if (!Number.isSafeInteger(candidate.quality?.quality?.id) || candidate.quality.quality.id <= 0 ||
        !Array.isArray(candidate.languages) || !candidate.languages.length ||
        candidate.languages.some(l => !Number.isSafeInteger(l?.id) || l.id <= 0)) {
        throw new ArrValidationError('Resolve unknown quality or languages before importing');
      }
      if (scope.downloadId && candidate.downloadId && scope.downloadId !== candidate.downloadId) {
        throw new ArrValidationError("Candidate download ID changed; inspect candidates again");
      }
      if (!Array.isArray(candidate.rejections ?? []) || (candidate.rejections ?? []).some(r => typeof r?.reason !== "string")) {
        throw new ArrValidationError("Import rejection metadata is invalid; inspect candidates again");
      }
      const reasons = (candidate.rejections ?? []).map(r => r.reason);
      const acknowledged = file.acknowledgedRejections ?? [];
      if (reasons.some(r => !isPreferenceRejection(r) || !acknowledged.includes(r)) || acknowledged.some(r => !reasons.includes(r))) {
        throw new ArrValidationError('Import rejections are substantive, changed or not explicitly acknowledged; inspect candidates again');
      }
      return {
        path: candidate.path, folderName: candidate.folderName, movieId: file.movieId,
        quality: candidate.quality, languages: candidate.languages,
        releaseGroup: candidate.releaseGroup, indexerFlags: candidate.indexerFlags,
        downloadId: candidate.downloadId || scope.downloadId,
      };
    });
    return this.request('/command', { method: 'POST', body: JSON.stringify({ name: 'ManualImport', files: selected, importMode }) });
  }

  async getCommand(commandId: number): Promise<unknown> {
    if (!Number.isSafeInteger(commandId) || commandId <= 0) throw new ArrValidationError('Invalid commandId');
    return this.request(`/command/${pathId(commandId)}`);
  }

  async grabMovieRelease(movieId: number, indexerId: number, guid: string, acknowledgedRejections: string[] = []): Promise<unknown> {
    const releases = await this.request<Array<{ indexerId?: number; guid?: string; downloadAllowed?: boolean; rejected?: boolean; rejections?: string[] }>>(`/release?movieId=${pathId(movieId)}`);
    const matches = releases.filter(r => r.indexerId === indexerId && r.guid === guid);
    if (matches.length !== 1) throw new ArrValidationError("Selected release is missing or ambiguous; inspect current results");
    const release = matches[0];
    if (!release) throw new ArrValidationError("Selected release is no longer available for this movie");
    const reasons = release.rejections ?? [];
    if (!Array.isArray(reasons) || reasons.some(reason => typeof reason !== "string")) {
      throw new ArrValidationError("Release rejection metadata is invalid; inspect current results");
    }
    if ((release.rejected && reasons.length === 0) ||
      reasons.some(reason => !isPreferenceRejection(reason) || !acknowledgedRejections.includes(reason)) ||
      acknowledgedRejections.some(reason => !reasons.includes(reason))) {
      throw new ArrValidationError("Release rejections are substantive, unacknowledged, or changed; inspect current results");
    }
    if (release.downloadAllowed !== true) throw new ArrValidationError("Radarr reports that this release cannot be downloaded");
    return this['request']<unknown>('/release', { method: 'POST', body: JSON.stringify({ guid, indexerId }) });
  }

  async getMovieReleases(movieId: number): Promise<RadarrRelease[]> {
    return this['request']<RadarrRelease[]>(`/release?movieId=${pathId(movieId)}`);
  }

  async getMovieFiles(movieId: number): Promise<RadarrMovieFile[]> {
    return this['request']<RadarrMovieFile[]>(`/moviefile?movieId=${pathId(movieId)}`);
  }

  /**
   * Set the quality label of movie files (Manage Files > Edit quality), then read them back.
   * Only the label changes; the file is not renamed, moved or re-encoded.
   */
  async setMovieFileQuality(movieFileIds: number[], qualityName: string): Promise<{ before: RadarrMovieFile[]; after: RadarrMovieFile[] }> {
    const definitions = await this.getQualityDefinitions();
    const quality = definitions.map(d => d.quality).find(q => q.name.toLowerCase() === qualityName.trim().toLowerCase());
    if (!quality) throw new ArrValidationError(`"${qualityName}" is not a Radarr quality. Available: ${definitions.map(d => d.quality.name).join(', ')}`);
    const read = () => Promise.all(movieFileIds.map(id => this['request']<RadarrMovieFile>(`/moviefile/${pathId(id)}`)));
    const before = await read();
    await this['request']<unknown>('/moviefile/editor', {
      method: 'PUT',
      body: JSON.stringify({ movieFileIds, quality: { quality, revision: { version: 1, real: 0, isRepack: false } } }),
    });
    return { before, after: await read() };
  }

  constructor(config: ArrConfig) {
    super('radarr', config);
  }

  /**
   * Get all movies
   */
  async getMovies(): Promise<Movie[]> {
    return this['request']<Movie[]>('/movie');
  }

  /**
   * Get a specific movie
   */
  async getMovieById(id: number): Promise<Movie> {
    return this['request']<Movie>(`/movie/${pathId(id)}`);
  }

  /**
   * Search for movies
   */
  async searchMovies(term: string): Promise<SearchResult[]> {
    return this['request']<SearchResult[]>(`/movie/lookup?term=${encodeURIComponent(term)}`);
  }

  /**
   * Add a movie
   */
  async addMovie(movie: Partial<Movie> & { tmdbId: number; rootFolderPath: string; qualityProfileId: number }): Promise<Movie> {
    return this['request']<Movie>('/movie', {
      method: 'POST',
      body: JSON.stringify({
        ...movie,
        monitored: movie.monitored ?? true,
        addOptions: {
          searchForMovie: true,
        },
      }),
    });
  }

  /**
   * Trigger a search for a movie
   */
  async searchMovie(movieId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'MoviesSearch',
        movieIds: [movieId],
      }),
    });
  }

  /**
   * Trigger a search for multiple movies at once
   */
  async searchMoviesBulk(movieIds: number[]): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'MoviesSearch',
        movieIds,
      }),
    });
  }

  /**
   * Update a movie (PUT). Used to change qualityProfileId, monitored, tags, etc.
   */
  async updateMovie(movie: Movie): Promise<Movie> {
    return this['request']<Movie>(`/movie/${pathId(movie.id)}`, {
      method: 'PUT',
      body: JSON.stringify(movie),
    });
  }

  /**
   * Delete an item from the download queue
   */
  async deleteQueueItem(queueId: number, options: { removeFromClient?: boolean; blocklist?: boolean } = {}): Promise<void> {
    const params = new URLSearchParams();
    if (options.removeFromClient) params.append('removeFromClient', 'true');
    if (options.blocklist) params.append('blocklist', 'true');
    const query = params.toString() ? `?${params.toString()}` : '';
    await this['request']<void>(`/queue/${pathId(queueId)}${query}`, {
      method: 'DELETE',
    });
  }

  /**
   * Trigger a refresh for a specific movie
   */
  async refreshMovie(movieId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'RefreshMovie',
        movieIds: [movieId],
      }),
    });
  }
}

export class LidarrClient extends ArrClient {
  constructor(config: ArrConfig) {
    super('lidarr', config);
    this.apiVersion = 'v1';
  }

  /**
   * Get all artists
   */
  async getArtists(): Promise<Artist[]> {
    return this['request']<Artist[]>('/artist');
  }

  /**
   * Get a specific artist
   */
  async getArtistById(id: number): Promise<Artist> {
    return this['request']<Artist>(`/artist/${pathId(id)}`);
  }

  /**
   * Search for artists
   */
  async searchArtists(term: string): Promise<SearchResult[]> {
    return this['request']<SearchResult[]>(`/artist/lookup?term=${encodeURIComponent(term)}`);
  }

  /**
   * Add an artist
   */
  async addArtist(artist: Partial<Artist> & { foreignArtistId: string; rootFolderPath: string; qualityProfileId: number; metadataProfileId: number }): Promise<Artist> {
    return this['request']<Artist>('/artist', {
      method: 'POST',
      body: JSON.stringify({
        ...artist,
        monitored: artist.monitored ?? true,
        addOptions: {
          searchForMissingAlbums: true,
        },
      }),
    });
  }

  /**
   * Add an artist that already has a folder on disk. Lidarr uses the given path
   * as is (it builds a folder name only when no path is sent).
   */
  async addArtistAtPath(artist: { foreignArtistId: string; artistName: string; path: string; qualityProfileId: number; metadataProfileId: number; monitored: boolean; monitorNewItems: string; monitorAlbums: string; searchForMissingAlbums: boolean }): Promise<Artist> {
    const { monitorAlbums, searchForMissingAlbums, path, ...rest } = artist;
    return this['request']<Artist>('/artist', {
      method: 'POST',
      body: JSON.stringify({
        ...rest,
        path: checkAbsolutePath(path),
        tags: [],
        addOptions: { monitor: monitorAlbums, searchForMissingAlbums },
      }),
    });
  }

  /**
   * Get all albums, optionally filtered by artist
   */
  async getAlbums(artistId?: number): Promise<Album[]> {
    const url = artistId ? `/album?artistId=${pathId(artistId)}` : '/album';
    return this['request']<Album[]>(url);
  }

  /**
   * Get a specific album
   */
  async getAlbumById(id: number): Promise<Album> {
    return this['request']<Album>(`/album/${pathId(id)}`);
  }

  /**
   * Search for missing albums for an artist
   */
  async searchMissingAlbums(artistId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'ArtistSearch',
        artistId,
      }),
    });
  }

  /**
   * Search for a specific album
   */
  async searchAlbum(albumId: number): Promise<{ id: number }> {
    return this['request']<{ id: number }>('/command', {
      method: 'POST',
      body: JSON.stringify({
        name: 'AlbumSearch',
        albumIds: [albumId],
      }),
    });
  }

  /**
   * Get calendar (upcoming album releases)
   */
  async getCalendar(start?: string, end?: string): Promise<Album[]> {
    const params = new URLSearchParams();
    if (start) params.append('start', start);
    if (end) params.append('end', end);
    const query = params.toString() ? `?${params.toString()}` : '';
    return this['request']<Album[]>(`/calendar${query}`);
  }

  /**
   * Get metadata profiles
   */
  async getMetadataProfiles(): Promise<MetadataProfile[]> {
    return this['request']<MetadataProfile[]>('/metadataprofile');
  }

  /**
   * Refresh an artist's metadata and rescan the artist folder
   */
  async refreshArtist(artistId: number): Promise<LidarrCommand> {
    return this['request']<LidarrCommand>('/command', {
      method: 'POST',
      body: JSON.stringify({ name: 'RefreshArtist', artistId: Number(pathId(artistId)) }),
    });
  }

  /**
   * Rescan folders for new, changed or missing files. With no folders, Lidarr
   * scans every root folder.
   */
  async rescanFolders(folders?: string[]): Promise<LidarrCommand> {
    const body: Record<string, unknown> = { name: 'RescanFolders' };
    if (folders && folders.length > 0) body.folders = folders.map(f => checkAbsolutePath(f));
    return this['request']<LidarrCommand>('/command', { method: 'POST', body: JSON.stringify(body) });
  }

  /**
   * Read a command's status by ID
   */
  async getCommand(commandId: number): Promise<LidarrCommand> {
    return this['request']<LidarrCommand>(`/command/${pathId(commandId)}`);
  }

  /**
   * Get track files for an artist or an album
   */
  async getTrackFiles(filter: { artistId?: number; albumId?: number }): Promise<LidarrTrackFile[]> {
    if (filter.albumId) return this['request']<LidarrTrackFile[]>(`/trackfile?albumId=${pathId(filter.albumId)}`);
    if (filter.artistId) return this['request']<LidarrTrackFile[]>(`/trackfile?artistId=${pathId(filter.artistId)}`);
    throw new ArrValidationError('artistId or albumId is required');
  }

  /**
   * List a folder as Lidarr sees it (paths inside the Lidarr container)
   */
  async browseFolder(path: string, includeFiles: boolean): Promise<LidarrFolderListing> {
    const params = new URLSearchParams({ path: checkAbsolutePath(path), includeFiles: String(includeFiles) });
    return this['request']<LidarrFolderListing>(`/filesystem?${params.toString()}`);
  }

  /**
   * Preview the renames Lidarr would make for an artist under the current naming settings
   */
  async getRenamePreview(artistId: number, albumId?: number): Promise<LidarrRenamePreview[]> {
    const params = new URLSearchParams({ artistId: pathId(artistId) });
    if (albumId) params.append('albumId', pathId(albumId));
    return this['request']<LidarrRenamePreview[]>(`/rename?${params.toString()}`);
  }

  /**
   * Rename an artist's files to match the naming settings. Renames exactly the
   * files in the current preview, optionally limited to one album.
   */
  async renameFiles(artistId: number, albumId?: number): Promise<{ command?: LidarrCommand; files: LidarrRenamePreview[] }> {
    const files = await this.getRenamePreview(artistId, albumId);
    if (files.length === 0) return { files };
    const command = await this['request']<LidarrCommand>('/command', {
      method: 'POST',
      body: JSON.stringify({ name: 'RenameFiles', artistId: Number(pathId(artistId)), files: files.map(f => f.trackFileId) }),
    });
    return { command, files };
  }

  /**
   * Preview the tag changes Lidarr would write for an artist (optionally one album)
   */
  async getRetagPreview(artistId: number, albumId?: number): Promise<LidarrRetagPreview[]> {
    const params = new URLSearchParams({ artistId: pathId(artistId) });
    if (albumId) params.append('albumId', pathId(albumId));
    return this['request']<LidarrRetagPreview[]>(`/retag?${params.toString()}`);
  }

  /**
   * Write Lidarr's tags to exactly the files in the current retag preview
   */
  async retagFiles(artistId: number, albumId?: number): Promise<{ command?: LidarrCommand; files: LidarrRetagPreview[] }> {
    const files = await this.getRetagPreview(artistId, albumId);
    if (files.length === 0) return { files };
    const command = await this['request']<LidarrCommand>('/command', {
      method: 'POST',
      body: JSON.stringify({ name: 'RetagFiles', artistId: Number(pathId(artistId)), files: files.map(f => f.trackFileId) }),
    });
    return { command, files };
  }

  /**
   * Read the tag-writing settings (Settings > Metadata > Tagging)
   */
  async getTaggingSettings(): Promise<Record<string, unknown>> {
    return this['request']<Record<string, unknown>>('/config/metadataProvider');
  }

  /**
   * Update naming settings. Only the given fields change.
   */
  async updateNamingConfig(changes: LidarrNamingChanges): Promise<{ before: NamingConfig; after: NamingConfig }> {
    const before = await this.getNamingConfig() as NamingConfig & { id?: number };
    if (!before.id) throw new ArrValidationError('Lidarr naming config has no id');
    const updated = { ...before, ...changes };
    await this['request']<unknown>(`/config/naming/${pathId(before.id)}`, { method: 'PUT', body: JSON.stringify(updated) });
    const after = await this.getNamingConfig();
    return { before, after };
  }

  /**
   * Get the tracks of an album's selected edition, or of one given edition
   */
  async getTracks(filter: { albumId?: number; albumReleaseId?: number }): Promise<LidarrTrack[]> {
    if (filter.albumReleaseId) return this['request']<LidarrTrack[]>(`/track?albumReleaseId=${pathId(filter.albumReleaseId)}`);
    if (filter.albumId) return this['request']<LidarrTrack[]>(`/track?albumId=${pathId(filter.albumId)}`);
    throw new ArrValidationError('albumId or albumReleaseId is required');
  }

  /**
   * Select which edition (MusicBrainz release) of an album Lidarr tracks.
   * Everything else on the album is sent back unchanged.
   */
  async setAlbumEdition(albumId: number, releaseId: number, anyReleaseOk: boolean): Promise<{ before?: LidarrAlbumRelease; after?: LidarrAlbumRelease }> {
    const album = await this.getAlbumById(albumId) as Album & { releases: LidarrAlbumRelease[] };
    const releases = album.releases ?? [];
    if (!releases.some(r => r.id === releaseId)) {
      throw new ArrValidationError(`Edition ${releaseId} does not belong to album ${albumId}; check lidarr_get_album_editions`);
    }
    const updated = { ...album, anyReleaseOk, releases: releases.map(r => ({ ...r, monitored: r.id === releaseId })) };
    await this['request']<unknown>(`/album/${pathId(albumId)}`, { method: 'PUT', body: JSON.stringify(updated) });
    const after = await this.getAlbumById(albumId) as Album & { releases: LidarrAlbumRelease[] };
    return { before: releases.find(r => r.monitored), after: (after.releases ?? []).find(r => r.monitored) };
  }

  /**
   * Monitor or unmonitor albums
   */
  async setAlbumsMonitored(albumIds: number[], monitored: boolean): Promise<Album[]> {
    if (!albumIds.length) throw new ArrValidationError('Give at least one album ID');
    const ids = albumIds.map(id => Number(pathId(id)));
    return this['request']<Album[]>('/album/monitor', { method: 'PUT', body: JSON.stringify({ albumIds: ids, monitored }) });
  }

  /**
   * Change an artist's monitored flag and/or what happens to newly listed albums.
   * The bulk editor endpoint changes only the fields it is sent.
   */
  async setArtistMonitoring(artistId: number, changes: { monitored?: boolean; monitorNewItems?: string }): Promise<Artist> {
    await this['request']<unknown>('/artist/editor', { method: 'PUT', body: JSON.stringify({ artistIds: [Number(pathId(artistId))], ...changes }) });
    return this.getArtistById(artistId);
  }

  /**
   * Search the indexers for an album and return every result. Nothing is downloaded.
   */
  async searchReleases(albumId: number): Promise<LidarrRelease[]> {
    return this['request']<LidarrRelease[]>(`/release?albumId=${pathId(albumId)}`);
  }

  /**
   * Download one exact release from a fresh search. Every rejection Lidarr gives must be acknowledged.
   */
  async grabRelease(albumId: number, indexerId: number, guid: string, acknowledgedRejections: string[]): Promise<LidarrRelease> {
    const matches = (await this.searchReleases(albumId)).filter(r => r.indexerId === indexerId && r.guid === guid);
    const release = matches[0];
    if (matches.length !== 1 || !release) throw new ArrValidationError('Selected release is missing or ambiguous; run lidarr_search_releases again');
    const reasons = release.rejections ?? [];
    if ((release.rejected && reasons.length === 0) || reasons.some(r => !acknowledgedRejections.includes(r)) || acknowledgedRejections.some(r => !reasons.includes(r))) {
      throw new ArrValidationError(`Release rejections are not acknowledged or have changed: ${reasons.join('; ') || 'none given'}`);
    }
    if (release.downloadAllowed !== true) throw new ArrValidationError('Lidarr reports that this release cannot be downloaded');
    await this['request']<unknown>('/release', { method: 'POST', body: JSON.stringify({ guid, indexerId }) });
    return release;
  }

  /**
   * Scan a folder for audio files Lidarr could import, with its suggested match for each
   */
  async getManualImportCandidates(folder: string, artistId?: number): Promise<LidarrImportCandidate[]> {
    const params = new URLSearchParams({ folder: checkAbsolutePath(folder), filterExistingFiles: 'true', replaceExistingFiles: 'false' });
    if (artistId) params.append('artistId', pathId(artistId));
    return this['request']<LidarrImportCandidate[]>(`/manualimport?${params.toString()}`);
  }

  /**
   * Import chosen files as chosen tracks. Quality comes from a fresh scan, and
   * each track must belong to the given edition.
   */
  async manualImport(selection: LidarrImportSelection): Promise<LidarrCommand> {
    const { folder, artistId, albumId, albumReleaseId, files, importMode, replaceExistingFiles } = selection;
    if (!files.length || files.some(f => typeof f.path !== 'string' || !Array.isArray(f.trackIds) || !f.trackIds.length)) {
      throw new ArrValidationError('Give at least one file, each with a path and at least one track ID');
    }
    const paths = new Set(files.map(f => f.path));
    const trackIds = files.flatMap(f => f.trackIds);
    if (paths.size !== files.length || new Set(trackIds).size !== trackIds.length) {
      throw new ArrValidationError('Each file and each track can be used only once');
    }
    const album = await this.getAlbumById(albumId) as Album & { releases: LidarrAlbumRelease[] };
    if (album.artistId !== artistId) throw new ArrValidationError(`Album ${albumId} does not belong to artist ${artistId}`);
    if (!(album.releases ?? []).some(r => r.id === albumReleaseId && r.monitored)) {
      throw new ArrValidationError(`Edition ${albumReleaseId} is not the selected edition of album ${albumId}; use lidarr_set_album_edition first`);
    }
    const tracks = new Map((await this.getTracks({ albumReleaseId })).map(t => [t.id, t]));
    for (const id of trackIds) {
      const track = tracks.get(id);
      if (!track) throw new ArrValidationError(`Track ${id} is not on edition ${albumReleaseId}`);
      if (track.hasFile && !replaceExistingFiles) throw new ArrValidationError(`Track ${id} (${track.title}) already has a file; set replaceExistingFiles to replace it`);
    }
    const candidates = await this.getManualImportCandidates(folder, artistId);
    const selected = files.map(file => {
      const candidate = candidates.find(c => c.path === file.path);
      if (!candidate) throw new ArrValidationError(`File not found in the folder scan: ${file.path}`);
      if (!candidate.quality?.quality?.id) throw new ArrValidationError(`Unknown quality: ${file.path}`);
      return {
        path: file.path, artistId, albumId, albumReleaseId, trackIds: file.trackIds,
        quality: candidate.quality, releaseGroup: candidate.releaseGroup, indexerFlags: candidate.indexerFlags ?? 0,
        disableReleaseSwitching: true,
      };
    });
    return this['request']<LidarrCommand>('/command', {
      method: 'POST',
      body: JSON.stringify({ name: 'ManualImport', files: selected, importMode, replaceExistingFiles }),
    });
  }
}

export interface LidarrAlbumRelease {
  id: number;
  foreignReleaseId: string;
  title: string;
  status?: string;
  disambiguation?: string;
  trackCount: number;
  mediumCount?: number;
  format?: string;
  country?: string[];
  label?: string[];
  monitored: boolean;
}

export interface LidarrTrack {
  id: number;
  albumId: number;
  title: string;
  trackNumber?: string;
  absoluteTrackNumber?: number;
  mediumNumber?: number;
  duration?: number;
  hasFile?: boolean;
}

export interface LidarrRelease {
  guid: string;
  indexerId: number;
  indexer?: string;
  title: string;
  size?: number;
  quality?: { quality?: { name?: string } };
  protocol?: string;
  seeders?: number;
  age?: number;
  rejected?: boolean;
  rejections?: string[];
  downloadAllowed?: boolean;
}

export interface LidarrImportCandidate {
  path: string;
  name?: string;
  size?: number;
  album?: { id: number; title: string };
  albumReleaseId?: number;
  tracks?: LidarrTrack[];
  quality?: { quality?: { id?: number; name?: string } };
  releaseGroup?: string;
  indexerFlags?: number;
  rejections?: Array<{ reason: string }>;
}

export interface LidarrImportSelection {
  folder: string;
  artistId: number;
  albumId: number;
  albumReleaseId: number;
  files: Array<{ path: string; trackIds: number[] }>;
  importMode: 'copy' | 'move';
  replaceExistingFiles: boolean;
}

export interface LidarrCommand {
  id: number;
  name: string;
  status: string;
  message?: string;
  queued?: string;
  started?: string;
  ended?: string;
  duration?: string;
  body?: Record<string, unknown>;
}

export interface LidarrTrackFile {
  id: number;
  artistId: number;
  albumId: number;
  path: string;
  size: number;
  dateAdded?: string;
  quality?: { quality?: { name?: string } };
}

export interface LidarrFolderListing {
  parent?: string;
  directories?: Array<{ name: string; path: string }>;
  files?: Array<{ name: string; path: string; size?: number; lastModified?: string }>;
}

export interface LidarrRenamePreview {
  artistId: number;
  albumId: number;
  trackFileId: number;
  trackNumbers?: number[];
  existingPath: string;
  newPath: string;
}

export interface LidarrRetagPreview {
  artistId: number;
  albumId: number;
  trackFileId: number;
  trackNumbers?: number[];
  path: string;
  changes?: Array<{ field: string; oldValue?: string; newValue?: string }>;
}

export interface LidarrNamingChanges {
  renameTracks?: boolean;
  replaceIllegalCharacters?: boolean;
  colonReplacementFormat?: number;
  standardTrackFormat?: string;
  multiDiscTrackFormat?: string;
  artistFolderFormat?: string;
}

function checkAbsolutePath(path: string): string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 1024 || !path.startsWith('/') || /[\0\r\n]/.test(path)) {
    throw new ArrValidationError('Path must be an absolute path inside the Lidarr container, such as /media/music');
  }
  return path;
}

export interface IndexerStats {
  id: number;
  indexerId: number;
  indexerName: string;
  averageResponseTime: number;
  numberOfQueries: number;
  numberOfGrabs: number;
  numberOfRssQueries: number;
  numberOfAuthQueries: number;
  numberOfFailedQueries: number;
  numberOfFailedGrabs: number;
  numberOfFailedRssQueries: number;
  numberOfFailedAuthQueries: number;
}

export class ProwlarrClient extends ArrClient {
  constructor(config: ArrConfig) {
    super('prowlarr', config);
    this.apiVersion = 'v1';
  }

  /**
   * Get all indexers
   */
  async getIndexers(): Promise<Indexer[]> {
    return this['request']<Indexer[]>('/indexer');
  }

  /**
   * Test all indexers
   */
  async testAllIndexers(): Promise<Array<{ id: number; isValid: boolean; validationFailures: Array<{ propertyName: string; errorMessage: string }> }>> {
    return this['request']<Array<{ id: number; isValid: boolean; validationFailures: Array<{ propertyName: string; errorMessage: string }> }>>('/indexer/testall', { method: 'POST' });
  }

  /**
   * Test a specific indexer
   */
  async testIndexer(indexerId: number): Promise<{ id: number; isValid: boolean; validationFailures: Array<{ propertyName: string; errorMessage: string }> }> {
    return this['request']<{ id: number; isValid: boolean; validationFailures: Array<{ propertyName: string; errorMessage: string }> }>(`/indexer/${pathId(indexerId)}/test`, { method: 'POST' });
  }

  /**
   * Get indexer statistics
   */
  async getIndexerStats(): Promise<{ indexers: IndexerStats[] }> {
    return this['request']<{ indexers: IndexerStats[] }>('/indexerstats');
  }

  /**
   * Search across all indexers
   */
  async search(query: string, categories?: number[]): Promise<unknown[]> {
    const params = new URLSearchParams({ query });
    if (categories) {
      categories.forEach(c => params.append('categories', c.toString()));
    }
    return this['request']<unknown[]>(`/search?${params.toString()}`);
  }
}
