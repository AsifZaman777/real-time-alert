export type DisruptionEventType =
  | "blockade"
  | "strike"
  | "procession"
  | "clash"
  | "fire"
  | "waterlogging"
  | "accident"
  | "power_outage";

export interface NewsArticle {
  event?: string;
  ingested_at: string;
  crawled_at?: string;
  source: string;
  site_key?: string;
  lang?: "en" | "bn";
  language?: "en" | "bn" | string;
  url: string;
  headline: string;
  title?: string;
  description: string;
  body_preview?: string;
  body?: string;
  body_text?: string;
  word_count?: number;
  keywords?: string[];
  author?: string;
  section?: string;
  published: string | null;
  published_at?: string | null;
  published_at_raw?: string | null;
  lag_minutes?: number | null;
  updated?: string | null;
  duplicate_of?: string | null;
  is_disruption?: boolean;
  disruption_detected?: boolean;
  event_types?: DisruptionEventType[];
  disruption_tags?: string[];
  locations?: string[];
  time_windows?: string[];
  _seq?: number;
  /** Client-only: epoch ms when this article arrived via live polling. */
  _received_at?: number;
}

export interface ConfiguredSource {
  key: string;
  name: string;
  lang: "en" | "bn";
  home: string;
  host: string;
  feeds: string[];
  seeds_count: number;
}

export interface DebugPayload {
  date: string;
  log_lines: string[];
  seen_stats: Record<string, Record<string, number>>;
  configured_sources?: ConfiguredSource[];
}

export interface CrowdMetrics {
  h3_index?: string;
  h3_resolution?: number;
  gathering_size: number;
  online_devices?: number;
  dbscan_core_devices?: number;
  ambient_noise_devices?: number;
  devices_per_100m?: number;
  baseline_size: number;
  surge_ratio: number;
  z_score_sigma?: number;
  is_normal_hub_crowd?: boolean;
  avg_speed_kmh: number;
  stuck_percent?: number;
  moving_percent?: number;
  mobility_state?: string;
  dwell_minutes?: number;
  gathering_radius_m: number;
  citizen_reports: number;
  confirm_votes: number;
  clear_votes: number;
  crowd_weight_bonus: number;
  crowd_weight_percent: number;
  pre_news_lead_minutes: number;
  crowd_status: string;
  is_pre_news_crowd: boolean;
}

export interface GoldAlertCluster {
  cluster_id: string;
  date: string;
  area: string;
  city: string;
  lat: number;
  lon: number;
  event_type: DisruptionEventType | string;
  credibility_score: number;
  veracity_status: string;
  source_count: number;
  sources: string[];
  languages: string[];
  time_windows: string[];
  first_reported: string | null;
  last_updated: string | null;
  is_pre_news_crowd?: boolean;
  crowd_metrics?: CrowdMetrics;
  sample_headline: string;
  articles: Array<{
    headline: string;
    source: string;
    lang: string;
    url: string;
    published: string | null;
    ingested_at: string;
  }>;
}

export interface CloudLakehouseMeta {
  provider?: string;
  cloud_enabled?: boolean;
  bronze_uri?: string;
  silver_uri?: string;
  gold_uri?: string;
  last_sync_at?: string;
  sync_status?: string;
  last_error?: string | null;
}

export interface LakehouseArchiveStatus {
  r2_configured?: boolean;
  bucket?: string;
  retention_hours?: number;
  r2_folder_schema?: string;
  local_log_files?: Array<{ name: string; size_bytes: number }>;
  last_run?: {
    last_checked_at?: string;
    archive_timestamp_folder?: string;
    prune_cutoff_date?: string;
    uploaded?: string[];
    pruned?: string[];
    errors?: string[];
  };
}

export interface LakehouseSnapshot {
  date: string;
  window?: string;
  cloud_lakehouse?: CloudLakehouseMeta;
  layers: {
    bronze: {
      table: string;
      format: string;
      record_count: number;
      total_words: number;
      sources_active: number;
    };
    silver: {
      table: string;
      format: string;
      record_count: number;
      deduplicated_count: number;
    };
    gold: {
      table: string;
      format: string;
      alert_clusters: number;
      confirmed_multi_source: number;
    };
  };
  gold_alerts: GoldAlertCluster[];
  area_metadata: Record<string, { lat: number; lon: number; city: string }>;
  rolling_48h_window?: string;
  rolling_48h_layers?: LakehouseSnapshot["layers"];
  rolling_48h_gold_alerts?: GoldAlertCluster[];
  archive_status?: LakehouseArchiveStatus;
}

export interface EdgeTodoItem {
  id: string;
  title: string;
  destinationArea: string;
  viaAreas: string[];
  plannedTime: string;
  active: boolean;
}

export interface EdgeUserProfile {
  homeArea: string;
  currentArea: string;
  radiusKm: number;
  watchedEvents: DisruptionEventType[];
  todos: EdgeTodoItem[];
}

export interface R2FileItem {
  key: string;
  name: string;
  folder: string;
  prefix: string;
  size: number;
  ext: string;
  last_modified: string;
  date: string;
}

export interface R2SubfolderSummary {
  name: string;
  prefix: string;
  file_count: number;
  total_bytes: number;
  latest_modified: string;
}

export interface R2FolderSummary {
  folder: string;
  prefix: string;
  file_count: number;
  total_bytes: number;
  pct_of_used: number;
  latest_modified: string;
  subfolders: R2SubfolderSummary[];
  files: R2FileItem[];
}

export interface R2OverviewPayload {
  configured: boolean;
  provider: string;
  bucket: string;
  endpoint?: string;
  admin_secret_required?: boolean;
  last_sync_at?: string | null;
  sync_status?: string;
  quota_bytes: number;
  used_bytes: number;
  remaining_bytes: number;
  used_percent: number;
  total_objects: number;
  folders: R2FolderSummary[];
  by_format: Array<{ ext: string; count: number; bytes: number }>;
  by_date: Array<{
    date: string;
    raw_bytes: number;
    bronze_bytes: number;
    silver_bytes: number;
    gold_bytes: number;
    archive_bytes: number;
    total_bytes: number;
    files: number;
  }>;
  generated_at?: string;
  error?: string;
  backend_origin?: string;
  direct_api_base?: string;
}

export interface R2AnalyticsPayload {
  generated_at: string;
  scan_duration_ms: number;
  truncated: boolean;
  files_scanned: number;
  total_files: number;
  bytes_scanned: number;
  summary: {
    raw_articles: number;
    bronze_articles: number;
    silver_disruptions: number;
    gold_clusters: number;
    gold_confirmed_multi_source: number;
    total_words: number;
    avg_words_per_article: number;
    distinct_sources: number;
    distinct_areas: number;
    seen_urls_total: number;
    archive_txt_count: number;
  };
  veracity_tiers: Record<string, number>;
  by_language: Array<{ lang: string; count: number }>;
  by_event_type: Array<{ event_type: string; count: number }>;
  by_area: Array<{ area: string; count: number }>;
  by_source: Array<{ source: string; count: number }>;
  by_date: Array<{
    date: string;
    raw_articles: number;
    bronze_articles: number;
    silver_disruptions: number;
    gold_clusters: number;
    bytes: number;
  }>;
  seen_urls_by_domain: Array<{ domain: string; ok: number; other: number; total: number }>;
  archives: Array<{
    key: string;
    name: string;
    folder: string;
    size: number;
    last_modified: string;
    date: string;
  }>;
  error?: string;
}

