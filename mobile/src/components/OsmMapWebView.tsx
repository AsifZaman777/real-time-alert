import React, { useEffect, useMemo, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { WebView, WebViewMessageEvent, WebViewProps } from "react-native-webview";
import {
  Coordinates,
  DangerRoadSegment,
  GoldAlert,
  VerifiedHeatmapZone,
} from "../types/alert";
import { formatNewsTimestamp } from "../services/notifications";
import { useI18n } from "../i18n";

const TypedWebView = WebView as unknown as React.ComponentType<
  WebViewProps & { ref?: React.Ref<{ injectJavaScript: (script: string) => void }> }
>;

export interface RouteRoadGeometry {
  polyline?: number[][];
  alt_polyline?: number[][];
  route_distance_km?: number;
  duration_min?: number;
  road_names?: string[];
  danger_segments?: DangerRoadSegment[];
}

interface OsmMapWebViewProps {
  currentLocation: Coordinates;
  destination: Coordinates | null;
  todoText: string;
  alerts: GoldAlert[];
  bleHeatmaps?: VerifiedHeatmapZone[];
  routeAlertIds: Set<string>;
  routeGeometry?: RouteRoadGeometry | null;
  focusCoords?: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  fitRouteNonce?: number;
  pinMode?: boolean;
  onPinDestination: (lat: number, lon: number, roadLabel?: string) => void;
  onUnpinDestination?: () => void;
  onSelectArea: (area: string) => void;
}

export const OsmMapWebView: React.FC<OsmMapWebViewProps> = ({
  currentLocation,
  destination,
  todoText,
  alerts,
  bleHeatmaps = [],
  routeAlertIds,
  routeGeometry,
  focusCoords,
  fitRouteNonce,
  pinMode = false,
  onPinDestination,
  onUnpinDestination,
  onSelectArea,
}) => {
  const { lang, t, tEvent } = useI18n();
  const webRef = useRef<{ injectJavaScript: (script: string) => void } | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const hudStrings = useMemo(
    () => ({
      staticCrowd: t("hudStaticCrowd"),
      slowCrowd: t("hudSlowCrowd"),
      movingFlow: t("hudMovingFlow"),
      surrounding: t("hudSurrounding"),
      staticLbl: t("hudStatic"),
      movingLbl: t("hudMoving"),
      speedLbl: t("hudSpeed"),
      radiusNote: t("hudRadiusNote"),
      appsLbl: t("hudApps"),
      altRoute: t("hudAltRoute"),
      detailsLbl: t("hudDetails"),
      avoidLbl: t("avoidRoad"),
      removePin: t("removePin"),
    }),
    [t]
  );

  // Group verified newspaper/portal alerts by area across Bangladesh
  const areaMarkers = useMemo(() => {
    const grouped = new Map<
      string,
      {
        area: string;
        lat: number;
        lon: number;
        color: string;
        hasCritical: boolean;
        onRoute: boolean;
        clusterCount: number;
        maxSources: number;
        topEvent: string;
        topEventLabel: string;
        topHeadline: string;
        publishedTime: string;
        veracitySummary: string;
        affectedRoad?: string;
        isRecent3h: boolean;
      }
    >();

    for (const a of alerts) {
      const existing = grouped.get(a.area);
      const isRoute = routeAlertIds.has(a.cluster_id) || Boolean(a.on_route);
      const isRed = a.color === "#EF4444" || a.severity === "CRITICAL";
      const isRecent =
        typeof a.is_recent_3h === "boolean"
          ? a.is_recent_3h
          : (a.age_minutes ?? 9999) <= 180;
      const latestArt = a.articles?.[0];
      const pubTime = formatNewsTimestamp(
        latestArt?.published || a.last_updated,
        latestArt?.ingested_at
      );
      const srcCount = Math.max(1, a.source_count || (a.sources?.length ?? 1));

      if (!existing) {
        grouped.set(a.area, {
          area: a.area,
          lat: a.lat,
          lon: a.lon,
          color: a.color || "#EF4444",
          hasCritical: isRed,
          onRoute: isRoute,
          clusterCount: 1,
          maxSources: srcCount,
          topEvent: a.event_type,
          topEventLabel: tEvent(a.event_type),
          topHeadline: a.sample_headline || "",
          publishedTime: pubTime,
          veracitySummary: a.veracity_summary || "",
          affectedRoad: a.affected_road,
          isRecent3h: isRecent,
        });
      } else {
        existing.clusterCount += 1;
        existing.hasCritical = existing.hasCritical || isRed;
        if (existing.hasCritical) existing.color = "#EF4444";
        existing.onRoute = existing.onRoute || isRoute;
        existing.isRecent3h = existing.isRecent3h || isRecent;
        existing.maxSources = Math.max(existing.maxSources, srcCount);
        if (!existing.affectedRoad && a.affected_road) {
          existing.affectedRoad = a.affected_road;
        }
      }
    }
    return Array.from(grouped.values());
  }, [alerts, routeAlertIds, tEvent]);

  const html = useMemo(
    () => `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="https://unpkg.com/leaflet.heat@0.2.0/dist/leaflet-heat.js"></script>
  <style>
    html, body, #map {
      margin: 0; padding: 0; width: 100%; height: 100%;
      background: #F8F9FA;
      -webkit-user-select: none; user-select: none;
      -webkit-touch-callout: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .leaflet-tile-pane {
      filter: brightness(1.04) contrast(0.95) saturate(0.85);
    }
    .leaflet-control-attribution {
      background: rgba(255, 255, 255, 0.85) !important;
      color: #64748B !important;
      font-size: 9px !important;
      border-radius: 6px 0 0 0;
    }
    .custom-pin-wrapper {
      background: transparent !important;
      border: none !important;
    }
    .user-wrap {
      position: relative;
      display: flex; align-items: center; justify-content: center;
      width: 26px; height: 26px;
      transform: translate(-50%, -50%);
    }
    .user-pulse {
      position: absolute;
      width: 40px; height: 40px; border-radius: 50%;
      background: rgba(66, 133, 244, 0.28);
      animation: pulseRing 2s ease-out infinite;
    }
    .user-dot {
      width: 16px; height: 16px; border-radius: 50%;
      background: #1A73E8; border: 3px solid #FFFFFF;
      box-shadow: 0 2px 8px rgba(26, 115, 232, 0.65);
      z-index: 2;
    }
    @keyframes pulseRing {
      0% { transform: scale(0.55); opacity: 0.95; }
      100% { transform: scale(1.9); opacity: 0; }
    }

    /* High-Precision Blinking Red Hazard Dot placed directly on the intercepted road & event */
    .road-hazard-dot-wrap {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      transform: translate(-50%, -50%);
      cursor: pointer;
    }
    .road-hazard-pulse-outer {
      position: absolute;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      background: rgba(220, 38, 38, 0.28);
      border: 1.5px solid rgba(239, 68, 68, 0.65);
      animation: hazardRipple 1.25s cubic-bezier(0.16, 1, 0.3, 1) infinite;
    }
    .road-hazard-pulse {
      position: absolute;
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(239, 68, 68, 0.52);
      animation: hazardRipple 1.25s cubic-bezier(0.16, 1, 0.3, 1) 0.35s infinite;
    }
    .road-hazard-core {
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #DC2626;
      border: 2.5px solid #FFFFFF;
      box-shadow: 0 0 12px rgba(220, 38, 38, 0.95), 0 2px 6px rgba(15, 23, 42, 0.45);
      z-index: 3;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: coreBlink 0.9s ease-in-out infinite alternate;
    }
    .road-hazard-inner {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #FFFFFF;
    }
    @keyframes hazardRipple {
      0% { transform: scale(0.45); opacity: 1; }
      100% { transform: scale(1.75); opacity: 0; }
    }
    @keyframes coreBlink {
      0% { background: #EF4444; transform: scale(0.94); box-shadow: 0 0 8px rgba(239, 68, 68, 0.8); }
      100% { background: #B91C1C; transform: scale(1.1); box-shadow: 0 0 16px rgba(220, 38, 38, 1); }
    }

    /* Blinking Red Badge for On-Route / Intercepted Event Centers */
    .area-badge-onroute {
      background: #DC2626 !important;
      border: 2px solid #FFFFFF !important;
      box-shadow: 0 0 14px rgba(220, 38, 38, 0.85), 0 3px 8px rgba(15, 23, 42, 0.35) !important;
      animation: badgeAlertBlink 0.95s ease-in-out infinite alternate;
      opacity: 1 !important;
      z-index: 10;
    }
    .onroute-dot-indicator {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #FFFFFF;
      box-shadow: 0 0 6px #FFFFFF;
    }
    @keyframes badgeAlertBlink {
      0% { transform: translate(-50%, -50%) scale(0.97); background: #EF4444; }
      100% { transform: translate(-50%, -50%) scale(1.06); background: #B91C1C; }
    }

    /* Google Maps-style Teardrop Pin with Drop Bounce */
    .gmap-pin-container {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      transform: translate(-50%, -100%);
      animation: gmapDropBounce 0.42s cubic-bezier(0.22, 1.28, 0.36, 1);
    }
    @keyframes gmapDropBounce {
      0% { transform: translate(-50%, -180%) scale(0.7); opacity: 0; }
      65% { transform: translate(-50%, -95%) scale(1.06); opacity: 1; }
      85% { transform: translate(-50%, -104%) scale(0.97); }
      100% { transform: translate(-50%, -100%) scale(1); }
    }
    .gmap-pin-label {
      background: rgba(255, 255, 255, 0.96);
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      color: #0F172A;
      font-weight: 800;
      font-size: 11px;
      padding: 3.5px 10px;
      border-radius: 999px;
      border: 1.5px solid #EA4335;
      white-space: nowrap;
      max-width: 190px;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 3px 10px rgba(15, 23, 42, 0.18);
      margin-bottom: 3px;
    }
    .gmap-pin-svg {
      width: 32px;
      height: 40px;
      filter: drop-shadow(0 4px 6px rgba(15, 23, 42, 0.3));
    }
    .gmap-pin-shadow {
      width: 12px;
      height: 4px;
      border-radius: 50%;
      background: rgba(15, 23, 42, 0.25);
      margin-top: -2px;
    }

    /* Google Maps-Style White Route ETA Callout Pill */
    .leaflet-tooltip.leaflet-route-eta {
      background: #FFFFFF !important;
      color: #1967D2 !important;
      border: 1.5px solid #AECBFA !important;
      border-radius: 999px !important;
      font-weight: 800 !important;
      font-size: 10.5px !important;
      padding: 3px 9px !important;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.18) !important;
      pointer-events: none !important;
    }
    .leaflet-tooltip.leaflet-route-eta::before {
      display: none !important;
    }

    /* Clean Google Maps White Card Popup when clicking a Red Hazard Dot */
    .leaflet-popup.leaflet-avoid-popup .leaflet-popup-content-wrapper {
      background: rgba(255, 255, 255, 0.98) !important;
      backdrop-filter: blur(8px) !important;
      -webkit-backdrop-filter: blur(8px) !important;
      color: #0F172A !important;
      border: 1.5px solid #EF4444 !important;
      border-radius: 14px !important;
      padding: 0 !important;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(239, 68, 68, 0.2) !important;
    }
    .leaflet-popup.leaflet-avoid-popup .leaflet-popup-content {
      margin: 10px 12px !important;
      width: 220px !important;
    }
    .leaflet-popup.leaflet-avoid-popup .leaflet-popup-tip {
      background: #FFFFFF !important;
      border: 1px solid #EF4444 !important;
    }
    .leaflet-popup.leaflet-avoid-popup a.leaflet-popup-close-button {
      color: #64748B !important;
      font-size: 16px !important;
      top: 6px !important;
      right: 7px !important;
    }

    .avoid-header {
      display: inline-flex;
      align-items: center;
      background: #FEE2E2;
      border: 1px solid #FECACA;
      border-radius: 6px;
      padding: 2px 7px;
      margin-bottom: 5px;
    }
    .avoid-badge-text {
      color: #DC2626;
      font-size: 9.5px;
      font-weight: 900;
      letter-spacing: 0.3px;
      text-transform: uppercase;
    }
    .avoid-road-name {
      color: #0F172A;
      font-size: 11.5px;
      font-weight: 800;
      margin-bottom: 3px;
    }
    .avoid-headline {
      color: #334155;
      font-size: 10.5px;
      line-height: 14px;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      margin-bottom: 7px;
    }
    .avoid-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      color: #0284C7;
      font-size: 9.5px;
      font-weight: 700;
      border-top: 1px solid #E2E8F0;
      padding-top: 5px;
      cursor: pointer;
    }
    .avoid-open-btn {
      background: #EF4444;
      color: #FFFFFF;
      padding: 2.5px 8px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 800;
    }

    /* Crisp Area Badges for off-route alerts on White Map */
    .area-badge {
      display: inline-flex; align-items: center; gap: 4px;
      width: max-content;
      color: #FFFFFF;
      font-size: 10.5px; font-weight: 800; padding: 3px 8px;
      border-radius: 999px; border: 1.8px solid #FFFFFF;
      white-space: nowrap; box-shadow: 0 2px 7px rgba(15, 23, 42, 0.25);
      transform: translate(-50%, -50%);
      opacity: 0.95;
    }
    .area-count {
      background: rgba(0, 0, 0, 0.28); border-radius: 999px;
      padding: 0px 5px; font-size: 9.5px; font-weight: 800;
    }

    @keyframes dangerPulse {
      0% { stroke-opacity: 0.95; }
      50% { stroke-opacity: 0.6; }
      100% { stroke-opacity: 0.95; }
    }
    .leaflet-danger-road {
      animation: dangerPulse 1.5s ease-in-out infinite;
    }

    /* Clickable BLE Crowd Heatmap HUD */
    #crowd-hud {
      position: fixed;
      left: 50%;
      bottom: 88px;
      transform: translateX(-50%);
      width: min(320px, calc(100vw - 24px));
      background: rgba(255, 255, 255, 0.97);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      border: 1.5px solid #CBD5E1;
      border-radius: 18px;
      padding: 12px 14px;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.22);
      z-index: 1200;
      display: none;
    }
    .hud-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
    }
    .hud-area {
      color: #0F172A;
      font-size: 14.5px;
      font-weight: 800;
    }
    .hud-intensity-pill {
      font-size: 10px;
      font-weight: 800;
      padding: 2.5px 8px;
      border-radius: 999px;
      text-transform: uppercase;
    }
    .hud-pattern-row {
      font-size: 10.5px;
      font-weight: 700;
      color: #0F172A;
      background: #F1F5F9;
      border-radius: 8px;
      padding: 5px 8px;
      margin-bottom: 8px;
    }
    .hud-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      margin-bottom: 8px;
    }
    .hud-stat-box {
      background: #F8FAFC;
      border: 1px solid #E2E8F0;
      border-radius: 10px;
      padding: 6px 8px;
      text-align: center;
    }
    .hud-stat-val {
      font-size: 13.5px;
      font-weight: 800;
      color: #0F172A;
    }
    .hud-stat-lbl {
      font-size: 9.5px;
      font-weight: 700;
      color: #64748B;
      margin-top: 1px;
    }
    .hud-bar-track {
      height: 7px;
      background: #22C55E;
      border-radius: 999px;
      overflow: hidden;
      margin-bottom: 6px;
    }
    .hud-bar-stuck {
      height: 100%;
      background: #EF4444;
    }
    .hud-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      font-weight: 700;
      color: #475569;
    }
  </style>
</head>
<body>
  <div id="map"></div>
  <div id="crowd-hud"></div>
  <script>
    const map = L.map('map', {
      zoomControl: false,
      attributionControl: true,
      inertia: true,
      closePopupOnClick: true
    }).setView([23.7600, 90.3950], 12);

    // Free OpenStreetMap tiles (no API key required) styled in clean Google-Maps-like white daylight mode
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '© OpenStreetMap'
    }).addTo(map);

    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);

    const routeLayerGroup = L.featureGroup().addTo(map);
    const dangerRoadLayerGroup = L.featureGroup().addTo(map);
    const heatmapLayerGroup = L.featureGroup().addTo(map);
    const alertMarkerLayerGroup = L.featureGroup().addTo(map);

    let userMarker = null;
    let destMarker = null;
    let currentPinMode = false;
    let currentHudStrs = {
      staticCrowd: 'STATIC / STUCK',
      slowCrowd: 'SLOW TRAFFIC',
      movingFlow: 'MOVING FLOW',
      surrounding: 'Surrounding',
      staticLbl: 'Static',
      movingLbl: 'Moving',
      speedLbl: 'Speed',
      radiusNote: '50m scan',
      appsLbl: 'open app(s)',
      altRoute: 'Alternative Route',
      detailsLbl: 'Details',
      avoidLbl: 'Avoid'
    };
    let lastRouteFetchId = 0;
    let lastUserSig = '';
    let lastDestSig = '';
    let lastRouteSig = '';
    let lastMarkersSig = '';
    let lastBleSig = '';
    let activeHudArea = null;

    function sendBridgeMessage(obj) {
      const str = JSON.stringify(obj);
      if (window.ReactNativeWebView && window.ReactNativeWebView.postMessage) {
        window.ReactNativeWebView.postMessage(str);
      } else if (window.parent && window.parent !== window) {
        window.parent.postMessage(str, '*');
      }
    }

    function triggerDropPin(lat, lon) {
      sendBridgeMessage({
        type: 'pinDestination',
        lat: lat,
        lon: lon
      });
    }

    // Progressive threshold color ramp (20, 50, 100, 150) — fewer people = lighter, more people = darker
    function getCrowdTier(count) {
      const n = Number(count || 0);
      if (n >= 150) return { outer: '#7F1D1D', core: '#450A0A', outerOp: 0.40, coreOp: 0.65, weight: 1.0, rOuter: 640, rCore: 420 };
      if (n >= 100) return { outer: '#DC2626', core: '#991B1B', outerOp: 0.34, coreOp: 0.54, weight: 0.80, rOuter: 580, rCore: 380 };
      if (n >= 50)  return { outer: '#EA580C', core: '#C2410C', outerOp: 0.28, coreOp: 0.44, weight: 0.60, rOuter: 520, rCore: 340 };
      if (n >= 20)  return { outer: '#F59E0B', core: '#D97706', outerOp: 0.22, coreOp: 0.34, weight: 0.40, rOuter: 460, rCore: 300 };
      return         { outer: '#FDE68A', core: '#F59E0B', outerOp: 0.14, coreOp: 0.22, weight: 0.20, rOuter: 390, rCore: 250 };
    }

    // Tap on empty map ONLY drops pin when user explicitly activated Pin Mode; otherwise closes HUD cleanly
    const hudEl = document.getElementById('crowd-hud');
    function hideCrowdHud() {
      activeHudArea = null;
      if (hudEl) hudEl.style.display = 'none';
    }

    function showBleCrowdHud(z) {
      if (!hudEl || !z) return;
      activeHudArea = z.area || null;
      const isStatic = z.mobility_state === 'STATIC' || (z.stuck_percent || 0) >= 65;
      const tier = getCrowdTier(z.total_mobiles || 1);
      const pillBg = tier.core;
      const pillCol = (z.total_mobiles || 0) >= 50 ? '#FFFFFF' : '#0F172A';
      const mobilityBadge = isStatic ? ('🔴 ' + currentHudStrs.staticCrowd) : (z.mobility_state === 'SLOW_MOVING' ? ('🟡 ' + currentHudStrs.slowCrowd) : ('🟢 ' + currentHudStrs.movingFlow));
      const totalCrowd = z.total_mobiles || 1;
      const staticCount = z.mobiles_stuck || 0;
      const movingCount = z.mobiles_moving || 0;
      const staticPct = z.stuck_percent || 0;
      const movingPct = z.moving_percent || (100 - staticPct);
      const patternText = z.crowd_pattern || '';
      const scannerCount = z.scanner_nodes_count || 1;
      const blePeers = z.ble_peers_count || 0;
      const wifiPeers = z.wifi_mobile_count ?? z.wifi_mobile_peers_count ?? 0;
      const wifiP2p = z.wifi_p2p_count || 0;
      const wifiLan = z.wifi_lan_count || 0;
      const cellLoad = z.cell_load_percent || 0;
      const cellNet = z.cell_network_type || '4G';
      const filtRouters = z.filtered_routers_count || 0;
      const filtAudio = z.filtered_audio_count || 0;
      const filtOther = z.filtered_other_count || 0;
      const filtTotal = filtRouters + filtAudio + filtOther;
      const filtLine = filtTotal > 0
        ? ('Filtered noise: ' + filtRouters + ' Router, ' + filtAudio + ' Audio/Watch' + (filtOther > 0 ? ', ' + filtOther + ' TV/PC' : ''))
        : '';

      hudEl.innerHTML = '<div class="hud-top">'
        +   '<span class="hud-area">📡 ' + escapeHtml(z.area) + '</span>'
        +   '<span class="hud-intensity-pill" style="background:' + pillBg + ';color:' + pillCol + ';">' + mobilityBadge + '</span>'
        + '</div>'
        + '<div class="hud-pattern-row">'
        +   (patternText ? ('<div>' + escapeHtml(patternText) + '</div>') : '')
        +   '<div style="font-size:9.5px;color:#475569;margin-top:2px;">'
        +     scannerCount + ' ' + currentHudStrs.appsLbl + ' • +' + blePeers + ' BLE • +' + wifiPeers + ' Wi-Fi (P2P:' + wifiP2p + ' LAN:' + wifiLan + ') • ' + escapeHtml(cellNet) + ' ' + cellLoad + '%'
        +   '</div>'
        +   (filtLine ? ('<div style="font-size:9px;color:#64748B;margin-top:2px;">' + escapeHtml(filtLine) + '</div>') : '')
        + '</div>'
        + '<div class="hud-grid">'
        +   '<div class="hud-stat-box">'
        +     '<div class="hud-stat-val">' + totalCrowd + '</div>'
        +     '<div class="hud-stat-lbl">' + escapeHtml(currentHudStrs.surrounding) + '</div>'
        +   '</div>'
        +   '<div class="hud-stat-box" style="background:#FEF2F2;border-color:#FECACA;">'
        +     '<div class="hud-stat-val" style="color:#DC2626;">' + staticCount + ' (' + staticPct + '%)</div>'
        +     '<div class="hud-stat-lbl" style="color:#B91C1C;">' + escapeHtml(currentHudStrs.staticLbl) + '</div>'
        +   '</div>'
        +   '<div class="hud-stat-box" style="background:#F0FDF4;border-color:#BBF7D0;">'
        +     '<div class="hud-stat-val" style="color:#15803D;">' + movingCount + ' (' + movingPct + '%)</div>'
        +     '<div class="hud-stat-lbl" style="color:#166534;">' + escapeHtml(currentHudStrs.movingLbl) + '</div>'
        +   '</div>'
        + '</div>'
        + '<div class="hud-bar-track">'
        +   '<div class="hud-bar-stuck" style="width:' + Math.min(100, Math.max(5, staticPct)) + '%;background:' + tier.core + ';"></div>'
        + '</div>'
        + '<div class="hud-footer">'
        +   '<span>' + escapeHtml(currentHudStrs.speedLbl) + ': ' + (z.avg_speed_kmh ?? 0) + ' km/h</span>'
        +   '<span style="color:#0284C7;">' + escapeHtml(currentHudStrs.radiusNote) + '</span>'
        + '</div>';
      hudEl.style.display = 'block';
    }

    map.on('click', function(e) {
      hideCrowdHud();
      if (currentPinMode) {
        triggerDropPin(e.latlng.lat, e.latlng.lng);
      }
    });

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    window.__selectArea = function(areaName) {
      sendBridgeMessage({ type: 'selectArea', area: areaName });
    };

    window.__unpinDestination = function() {
      sendBridgeMessage({ type: 'unpinDestination' });
    };

    // Exact perpendicular point-to-segment projection onto the route polyline (in meters)
    function projectPointToSegmentMeters(pLat, pLon, aLat, aLon, bLat, bLon) {
      const cosLat = Math.cos(((aLat + bLat) * 0.5) * Math.PI / 180);
      const mPerDegLat = 111320.0;
      const mPerDegLon = 111320.0 * cosLat;

      const bx = (bLon - aLon) * mPerDegLon;
      const by = (bLat - aLat) * mPerDegLat;
      const px = (pLon - aLon) * mPerDegLon;
      const py = (pLat - aLat) * mPerDegLat;

      const segLenSq = bx * bx + by * by;
      const t = segLenSq > 1e-6 ? Math.max(0.0, Math.min(1.0, (px * bx + py * by) / segLenSq)) : 0.0;
      const projX = t * bx;
      const projY = t * by;
      const distMeters = Math.hypot(px - projX, py - projY);
      const snapLat = aLat + t * (bLat - aLat);
      const snapLon = aLon + t * (bLon - aLon);
      return { distMeters: distMeters, snapLat: snapLat, snapLon: snapLon };
    }

    function projectPointToPolyline(lat, lon, poly, radiusMeters) {
      if (!poly || poly.length === 0) return null;
      if (poly.length === 1) {
        const d0 = L.latLng(lat, lon).distanceTo(L.latLng(poly[0][0], poly[0][1]));
        return {
          minDistMeters: d0,
          snapLat: poly[0][0],
          snapLon: poly[0][1],
          subCoords: [[poly[0][0], poly[0][1]], [lat, lon]]
        };
      }

      let minD = 9999999;
      let bestSnapLat = poly[0][0];
      let bestSnapLon = poly[0][1];
      let bestIdx = 0;

      for (let i = 0; i < poly.length - 1; i++) {
        const a = poly[i];
        const b = poly[i + 1];
        const info = projectPointToSegmentMeters(lat, lon, a[0], a[1], b[0], b[1]);
        if (info.distMeters < minD) {
          minD = info.distMeters;
          bestSnapLat = info.snapLat;
          bestSnapLon = info.snapLon;
          bestIdx = i;
        }
      }

      const subCoords = [];
      const eventLL = L.latLng(lat, lon);
      if (minD <= radiusMeters) {
        for (let i = 0; i < poly.length - 1; i++) {
          const a = poly[i];
          const b = poly[i + 1];
          const segInfo = projectPointToSegmentMeters(lat, lon, a[0], a[1], b[0], b[1]);
          if (segInfo.distMeters <= radiusMeters) {
            const segLen = L.latLng(a[0], a[1]).distanceTo(L.latLng(b[0], b[1]));
            const steps = Math.max(1, Math.min(10, Math.ceil(segLen / 140)));
            for (let s = 0; s <= steps; s++) {
              const t = s / steps;
              const ilat = a[0] + t * (b[0] - a[0]);
              const ilon = a[1] + t * (b[1] - a[1]);
              if (eventLL.distanceTo(L.latLng(ilat, ilon)) <= radiusMeters) {
                subCoords.push([ilat, ilon]);
              }
            }
          }
          if (i === bestIdx) {
            subCoords.push([bestSnapLat, bestSnapLon]);
          }
        }
      }

      if (subCoords.length < 2 && minD <= radiusMeters) {
        const a = poly[bestIdx];
        const b = poly[Math.min(poly.length - 1, bestIdx + 1)];
        subCoords.push([a[0], a[1]], [bestSnapLat, bestSnapLon], [b[0], b[1]]);
      }

      return {
        minDistMeters: minD,
        snapLat: bestSnapLat,
        snapLon: bestSnapLon,
        subCoords: subCoords
      };
    }

    function renderLeafletRoadNavigation(primaryPoly, altPoly, distKm, durMin, dangerSegs, markers) {
      routeLayerGroup.clearLayers();
      dangerRoadLayerGroup.clearLayers();

      // A. Alternative Road Route (Dashed Slate Polyline)
      if (altPoly && altPoly.length >= 2) {
        const altLine = L.polyline(altPoly, {
          color: '#64748B',
          weight: 4.5,
          opacity: 0.55,
          dashArray: '6, 8',
          lineCap: 'round'
        }).addTo(routeLayerGroup);

        altLine.bindTooltip(currentHudStrs.altRoute || 'Alternative Road Route', {
          sticky: true,
          direction: 'top'
        });
      }

      // B. Primary Minimum Road Route (Google Maps Navigation Blue)
      if (primaryPoly && primaryPoly.length >= 2) {
        L.polyline(primaryPoly, {
          color: '#185ABC',
          weight: 8.5,
          opacity: 0.9,
          lineCap: 'round',
          lineJoin: 'round'
        }).addTo(routeLayerGroup);

        L.polyline(primaryPoly, {
          color: '#4285F4',
          weight: 5.5,
          opacity: 1.0,
          lineCap: 'round',
          lineJoin: 'round'
        }).addTo(routeLayerGroup);

        // Compact translucent ETA pill offset slightly from the route
        if (distKm) {
          const etaLabel = distKm + ' km' + (durMin ? (' • ' + durMin + ' min') : '');
          const etaIdx = Math.floor(primaryPoly.length * 0.22);
          const etaLatLng = L.latLng(primaryPoly[etaIdx] || primaryPoly[0]);
          L.tooltip({
            permanent: true,
            direction: 'right',
            className: 'leaflet-route-eta',
            offset: [10, 0]
          })
            .setLatLng(etaLatLng)
            .setContent(etaLabel)
            .addTo(routeLayerGroup);
        }
      }

      // C. Highlight Affected Road Stretches in RED + Place Accurate Blinking Red Dots
      //    Strictly enforces the 3-hour recency filter (isRecent3h) and snaps every red dot
      //    to the EXACT perpendicular closest point on the rendered road polyline!
      const INTERCEPT_RADIUS_M = 1350;
      const mergedByArea = {};

      (dangerSegs || []).forEach(function(seg) {
        if (!seg || !seg.area) return;
        let snapLat = seg.tooltip_lat;
        let snapLon = seg.tooltip_lon;
        let coords = seg.coords || [];

        if (primaryPoly && primaryPoly.length >= 2) {
          const refLat = seg.event_lat || seg.tooltip_lat;
          const refLon = seg.event_lon || seg.tooltip_lon;
          const proj = projectPointToPolyline(refLat, refLon, primaryPoly, INTERCEPT_RADIUS_M);
          if (proj) {
            snapLat = proj.snapLat;
            snapLon = proj.snapLon;
            if (proj.subCoords && proj.subCoords.length >= 2) {
              coords = proj.subCoords;
            }
          }
        }

        mergedByArea[seg.area] = {
          area: seg.area,
          road_name: seg.road_name || (seg.area + ' Road'),
          event_type: seg.event_type,
          headline: seg.headline,
          veracity_summary: seg.veracity_summary,
          tooltip_lat: snapLat,
          tooltip_lon: snapLon,
          event_lat: seg.event_lat || snapLat,
          event_lon: seg.event_lon || snapLon,
          coords: coords
        };
      });

      if (primaryPoly && primaryPoly.length >= 2) {
        (markers || []).forEach(function(m) {
          // Strictly skip alerts older than 3 hours!
          if (!m.isRecent3h) return;
          const proj = projectPointToPolyline(m.lat, m.lon, primaryPoly, INTERCEPT_RADIUS_M);
          if (!proj) return;
          if (proj.minDistMeters <= INTERCEPT_RADIUS_M) {
            const existing = mergedByArea[m.area];
            if (!existing) {
              mergedByArea[m.area] = {
                area: m.area,
                road_name: m.affectedRoad || (m.area + ' Road'),
                event_type: m.topEventLabel || m.topEvent,
                headline: m.topHeadline || ('Active ' + m.topEvent + ' reported in ' + m.area),
                veracity_summary: m.veracitySummary || (m.maxSources + ' source(s)'),
                tooltip_lat: proj.snapLat,
                tooltip_lon: proj.snapLon,
                event_lat: m.lat,
                event_lon: m.lon,
                coords: proj.subCoords && proj.subCoords.length >= 2
                  ? proj.subCoords
                  : [[proj.snapLat, proj.snapLon], [m.lat, m.lon]]
              };
            } else {
              existing.tooltip_lat = proj.snapLat;
              existing.tooltip_lon = proj.snapLon;
              existing.event_lat = m.lat;
              existing.event_lon = m.lon;
              if (proj.subCoords && proj.subCoords.length >= 2) {
                existing.coords = proj.subCoords;
              }
            }
          }
        });
      }

      const uniqueDangers = Object.values(mergedByArea);
      const seenDangerAreas = {};

      uniqueDangers.forEach(function(seg) {
        seenDangerAreas[seg.area] = true;
        const evText = escapeHtml(String(seg.event_type || 'THREAT').replace(/_/g, ' ').toUpperCase());
        const roadTitle = escapeHtml(seg.road_name || (seg.area + ' Road'));
        const areaTitle = escapeHtml(seg.area || '');
        const headText = escapeHtml(seg.headline || '');
        const verText = escapeHtml(seg.veracity_summary || 'Verified alert');

        const popupHtml = '<div onclick="window.__selectArea(\\'' + areaTitle.replace(/'/g, "\\\\'") + '\\')">'
          + '<div class="avoid-header">'
          +   '<span class="avoid-badge-text">' + escapeHtml(currentHudStrs.avoidLbl) + ' • ' + evText + '</span>'
          + '</div>'
          + '<div class="avoid-road-name">' + roadTitle + ' (' + areaTitle + ')</div>'
          + (headText ? ('<div class="avoid-headline">' + headText + '</div>') : '')
          + '<div class="avoid-footer">'
          +   '<span>' + verText + '</span>'
          +   '<span class="avoid-open-btn">' + escapeHtml(currentHudStrs.detailsLbl) + ' ›</span>'
          + '</div>'
          + '</div>';

        const popupOpts = {
          className: 'leaflet-avoid-popup',
          closeButton: true,
          autoClose: true,
          closeOnClick: true,
          offset: [0, -6]
        };

        // 1. Draw the Red Road Stretch along the route
        if (seg.coords && seg.coords.length >= 2) {
          L.polyline(seg.coords, {
            color: '#7F1D1D',
            weight: 11,
            opacity: 0.72,
            lineCap: 'round',
            lineJoin: 'round'
          }).addTo(dangerRoadLayerGroup);

          const redRoad = L.polyline(seg.coords, {
            color: '#EF4444',
            weight: 6.5,
            opacity: 0.98,
            lineCap: 'round',
            lineJoin: 'round',
            className: 'leaflet-danger-road'
          }).addTo(dangerRoadLayerGroup);

          redRoad.bindPopup(popupHtml, popupOpts);
        }

        // 2. If event center is offset from the road snap point, draw a dashed red proximity connector
        if (seg.tooltip_lat && seg.tooltip_lon && seg.event_lat && seg.event_lon) {
          const sepMeters = L.latLng(seg.tooltip_lat, seg.tooltip_lon).distanceTo(
            L.latLng(seg.event_lat, seg.event_lon)
          );
          if (sepMeters > 55 && sepMeters <= INTERCEPT_RADIUS_M + 200) {
            L.polyline(
              [[seg.tooltip_lat, seg.tooltip_lon], [seg.event_lat, seg.event_lon]],
              {
                color: '#DC2626',
                weight: 2.5,
                opacity: 0.8,
                dashArray: '4, 6'
              }
            ).addTo(dangerRoadLayerGroup);
          }
        }

        // 3. Place the High-Precision Blinking Red Hazard Dot right on the intercepted route point
        if (seg.tooltip_lat && seg.tooltip_lon) {
          const redDotHtml = '<div class="road-hazard-dot-wrap">'
            + '<div class="road-hazard-pulse-outer"></div>'
            + '<div class="road-hazard-pulse"></div>'
            + '<div class="road-hazard-core"><div class="road-hazard-inner"></div></div>'
            + '</div>';

          const dotMarker = L.marker([seg.tooltip_lat, seg.tooltip_lon], {
            icon: L.divIcon({
              className: 'custom-pin-wrapper',
              html: redDotHtml,
              iconSize: [36, 36],
              iconAnchor: [18, 18]
            }),
            zIndexOffset: 980
          }).addTo(dangerRoadLayerGroup);

          dotMarker.bindPopup(popupHtml, popupOpts);
        }
      });

      return seenDangerAreas;
    }

    window.updateMapState = function(payload) {
      const { currentLocation, destination, todoText, markers, bleHeatmaps, routeGeometry, pinMode, hudStrings } = payload;
      currentPinMode = Boolean(pinMode);
      if (hudStrings) {
        currentHudStrs = hudStrings;
      }

      // 1. User Blue Pulsing Dot (only update if coordinates changed)
      const userSig = currentLocation.lat.toFixed(5) + ',' + currentLocation.lon.toFixed(5);
      if (userSig !== lastUserSig) {
        lastUserSig = userSig;
        if (userMarker) {
          userMarker.setLatLng([currentLocation.lat, currentLocation.lon]);
        } else {
          userMarker = L.marker([currentLocation.lat, currentLocation.lon], {
            icon: L.divIcon({
              className: 'custom-pin-wrapper',
              html: '<div class="user-wrap"><div class="user-pulse"></div><div class="user-dot"></div></div>',
              iconSize: [0, 0],
              iconAnchor: [0, 0]
            })
          }).addTo(map);
        }
      }

      // 2. Google Maps-style Red Teardrop Destination Pin (only moves via Pin button or search; removable via Unpin)
      let activeDangerAreas = {};
      if (!destination || typeof destination.lat !== 'number' || typeof destination.lon !== 'number') {
        lastDestSig = '';
        if (destMarker) {
          map.removeLayer(destMarker);
          destMarker = null;
        }
        lastRouteFetchId += 1;
        lastRouteSig = '';
        routeLayerGroup.clearLayers();
        dangerRoadLayerGroup.clearLayers();
      } else {
        const pinTitle = escapeHtml(destination.label || todoText || 'Pinned Destination');
        const destSig = destination.lat.toFixed(5) + ',' + destination.lon.toFixed(5) + ':' + pinTitle;
        if (destSig !== lastDestSig) {
          lastDestSig = destSig;
          if (destMarker) map.removeLayer(destMarker);
          const gmapPinHtml = '<div class="gmap-pin-container">'
            + '<div class="gmap-pin-label">' + pinTitle + '</div>'
            + '<svg class="gmap-pin-svg" viewBox="0 0 38 48" xmlns="http://www.w3.org/2000/svg">'
            +   '<path d="M19 2C9.6 2 2 9.6 2 19c0 12.6 15.2 26.2 16 26.9.6.5 1.4.5 2 0 .8-.7 16-14.3 16-26.9C36 9.6 28.4 2 19 2z" fill="#EA4335" stroke="#FFFFFF" stroke-width="2.5"/>'
            +   '<circle cx="19" cy="18.5" r="6.5" fill="#7F1D1D"/>'
            +   '<circle cx="19" cy="18.5" r="4" fill="#FFFFFF"/>'
            + '</svg>'
            + '<div class="gmap-pin-shadow"></div>'
            + '</div>';

          destMarker = L.marker([destination.lat, destination.lon], {
            draggable: false,
            icon: L.divIcon({
              className: 'custom-pin-wrapper',
              html: gmapPinHtml,
              iconSize: [0, 0],
              iconAnchor: [0, 0]
            }),
            zIndexOffset: 900
          }).addTo(map);

          const pinPopupHtml = '<div style="text-align:center;min-width:130px;padding:2px 4px;">'
            + '<div style="font-size:12px;font-weight:800;color:#0F172A;margin-bottom:6px;">📍 ' + pinTitle + '</div>'
            + '<button type="button" onclick="window.__unpinDestination()" style="width:100%;border:none;border-radius:8px;background:#DC2626;color:#FFFFFF;font-size:11px;font-weight:800;padding:6px 10px;cursor:pointer;">✕ ' + escapeHtml(currentHudStrs.removePin || 'Remove Pin') + '</button>'
            + '</div>';
          destMarker.bindPopup(pinPopupHtml, { closeButton: false, offset: [0, -28] });
        }

        // 3. Render Road Navigation Route + Red Road Stretches + Interactive Red Dots
        const markersSig = (markers || []).map(function(m) {
          return m.area + ':' + m.clusterCount + ':' + (m.onRoute ? '1' : '0') + ':' + m.color;
        }).join('|');
        const polyLen = (routeGeometry && routeGeometry.polyline) ? routeGeometry.polyline.length : 0;
        const dangerKeys = (routeGeometry && routeGeometry.danger_segments)
          ? routeGeometry.danger_segments.map(function(d) { return d.area + ':' + d.event_type; }).join('|')
          : '';
        const routeSig = userSig + '->' + destination.lat.toFixed(5) + ',' + destination.lon.toFixed(5)
          + '|p:' + polyLen + '|d:' + dangerKeys + '|m:' + markersSig;

        const isFallbackStraightLine =
          routeGeometry &&
          routeGeometry.road_names &&
          routeGeometry.road_names.length === 1 &&
          routeGeometry.road_names[0] === 'Direct Road Corridor';

        if (routeSig !== lastRouteSig) {
          lastRouteSig = routeSig;
          if (
            routeGeometry &&
            routeGeometry.polyline &&
            routeGeometry.polyline.length >= 2 &&
            !isFallbackStraightLine
          ) {
            activeDangerAreas = renderLeafletRoadNavigation(
              routeGeometry.polyline,
              routeGeometry.alt_polyline || [],
              routeGeometry.route_distance_km,
              routeGeometry.duration_min,
              routeGeometry.danger_segments || [],
              markers
            ) || {};
          } else {
            const fetchId = ++lastRouteFetchId;
            const osrmUrl = 'https://router.project-osrm.org/route/v1/driving/'
              + currentLocation.lon + ',' + currentLocation.lat + ';'
              + destination.lon + ',' + destination.lat
              + '?overview=full&geometries=geojson&alternatives=true';

            fetch(osrmUrl)
              .then(function(r) { return r.json(); })
              .then(function(data) {
                if (fetchId !== lastRouteFetchId) return;
                if (data && data.routes && data.routes.length > 0) {
                  const r0 = data.routes[0];
                  const poly0 = r0.geometry.coordinates.map(function(c) { return [c[1], c[0]]; });
                  const poly1 = data.routes[1]
                    ? data.routes[1].geometry.coordinates.map(function(c) { return [c[1], c[0]]; })
                    : [];
                  const dKm = Math.round((r0.distance / 1000) * 10) / 10;
                  const dMin = Math.max(1, Math.round(r0.duration / 60));
                  renderLeafletRoadNavigation(poly0, poly1, dKm, dMin, [], markers);
                }
              })
              .catch(function() {
                if (fetchId !== lastRouteFetchId) return;
                renderLeafletRoadNavigation(
                  [[currentLocation.lat, currentLocation.lon], [destination.lat, destination.lon]],
                  [],
                  null,
                  null,
                  [],
                  markers
                );
              });
          }
        }
      }

      // 4. Render Live BLE Proximity Heatmaps (Progressive thresholds: 20, 50, 100, 150)
      const bleList = bleHeatmaps || [];
      const bleSig = bleList.map(function(b) {
        return [
          b.area,
          Number(b.lat || 0).toFixed(4),
          Number(b.lon || 0).toFixed(4),
          b.total_mobiles || 0,
          b.mobiles_stuck || 0,
          b.mobiles_moving || 0,
          b.stuck_percent || 0,
          b.avg_speed_kmh || 0,
          b.mobility_state || '',
          b.crowd_pattern || '',
          b.scanner_nodes_count || 1,
          b.ble_peers_count || 0,
          b.wifi_mobile_count ?? b.wifi_mobile_peers_count ?? 0,
          b.wifi_p2p_count || 0,
          b.wifi_lan_count || 0,
          b.cell_load_percent || 0,
          b.cell_network_type || '',
          b.filtered_routers_count || 0,
          b.filtered_audio_count || 0,
          b.filtered_other_count || 0,
          b.last_ping_iso || ''
        ].join(':');
      }).join('|');
      if (bleSig !== lastBleSig) {
        lastBleSig = bleSig;
        heatmapLayerGroup.clearLayers();
        const heatPoints = [];
        let freshActiveZone = null;

        bleList.forEach(function(z) {
          if (activeHudArea && z.area === activeHudArea) {
            freshActiveZone = z;
          }
          const crowdCount = Number(z.total_mobiles || 1);
          const tier = getCrowdTier(crowdCount);

          heatPoints.push([z.lat, z.lon, tier.weight]);

          L.circle([z.lat, z.lon], {
            radius: tier.rOuter,
            stroke: false,
            fillColor: tier.outer,
            fillOpacity: tier.outerOp,
            interactive: false
          }).addTo(heatmapLayerGroup);

          const clickZone = L.circle([z.lat, z.lon], {
            radius: tier.rCore,
            color: tier.core,
            weight: 1.5,
            opacity: 0.72,
            fillColor: tier.core,
            fillOpacity: tier.coreOp,
            interactive: true
          }).addTo(heatmapLayerGroup);

          clickZone.on('click', function(ev) {
            L.DomEvent.stopPropagation(ev);
            showBleCrowdHud(z);
          });
        });

        if (heatPoints.length > 0 && typeof L.heatLayer === 'function') {
          L.heatLayer(heatPoints, {
            radius: 36,
            blur: 24,
            max: 1.0,
            minOpacity: 0.16,
            maxZoom: 15,
            gradient: {
              0.18: '#FDE68A',
              0.38: '#F59E0B',
              0.58: '#EA580C',
              0.78: '#DC2626',
              1.00: '#450A0A'
            }
          }).addTo(heatmapLayerGroup);
        }

        // Real-time refresh of currently open HUD without needing to tap again
        if (activeHudArea && hudEl && hudEl.style.display !== 'none') {
          if (freshActiveZone) {
            showBleCrowdHud(freshActiveZone);
          } else {
            hideCrowdHud();
          }
        }
      }

      // 5. Render Verified Newspaper Disruption Area Badges
      const fullMarkersSig = markersSig + '|da:' + Object.keys(activeDangerAreas).sort().join(',');
      if (fullMarkersSig !== lastMarkersSig) {
        lastMarkersSig = fullMarkersSig;
        alertMarkerLayerGroup.clearLayers();

        (markers || []).forEach(function(m) {
          const isIntercepted = Boolean(m.isRecent3h && (m.onRoute || activeDangerAreas[m.area]));
          const circleColor = isIntercepted ? '#DC2626' : m.color;
          const badgeClass = isIntercepted ? 'area-badge area-badge-onroute' : 'area-badge';
          const dotPrefix = isIntercepted ? '<span class="onroute-dot-indicator"></span>' : '';
          const htmlBadge = '<div class="' + badgeClass + '" style="background:' + circleColor + ';">'
            + dotPrefix
            + '<span>' + escapeHtml(m.area) + '</span>'
            + '<span class="area-count">' + m.clusterCount + '</span>'
            + '</div>';
          const marker = L.marker([m.lat, m.lon], {
            icon: L.divIcon({
              className: 'custom-pin-wrapper',
              html: htmlBadge,
              iconSize: [0, 0],
              iconAnchor: [0, 0]
            }),
            zIndexOffset: isIntercepted ? 920 : 400
          });
          marker.on('click', function(ev) {
            L.DomEvent.stopPropagation(ev);
            sendBridgeMessage({ type: 'selectArea', area: m.area });
          });
          marker.addTo(alertMarkerLayerGroup);
        });
      }
    };

    window.focusLocation = function(lat, lon, zoom) {
      map.flyTo([lat, lon], zoom || 14, { duration: 0.6 });
    };

    window.fitRouteBounds = function(lat1, lon1, lat2, lon2) {
      if (routeLayerGroup.getLayers().length > 0) {
        map.fitBounds(routeLayerGroup.getBounds(), { padding: [52, 52], maxZoom: 14 });
      } else {
        const bounds = L.latLngBounds([[lat1, lon1], [lat2, lon2]]);
        map.fitBounds(bounds, { padding: [52, 52], maxZoom: 14 });
      }
    };
  </script>
</body>
</html>`,
    []
  );

  const runScript = (js: string) => {
    if (Platform.OS === "web") {
      try {
        const win = iframeRef.current?.contentWindow as any;
        if (win) win.eval(js);
      } catch {}
    } else {
      webRef.current?.injectJavaScript(js);
    }
  };

  const pushStateToWebView = () => {
    const payload = JSON.stringify({
      currentLocation,
      destination,
      todoText,
      markers: areaMarkers,
      bleHeatmaps,
      routeGeometry: routeGeometry || null,
      pinMode,
      hudStrings,
      lang,
    });
    runScript(`window.updateMapState && window.updateMapState(${payload}); true;`);
  };

  useEffect(() => {
    pushStateToWebView();
  }, [currentLocation, destination, todoText, areaMarkers, bleHeatmaps, routeGeometry, pinMode, hudStrings, lang]);

  useEffect(() => {
    if (focusCoords) {
      runScript(
        `window.focusLocation && window.focusLocation(${focusCoords.lat}, ${focusCoords.lon}, ${focusCoords.zoom || 14}); true;`
      );
    }
  }, [focusCoords]);

  useEffect(() => {
    if (fitRouteNonce && fitRouteNonce > 0 && destination) {
      runScript(
        `window.fitRouteBounds && window.fitRouteBounds(${currentLocation.lat}, ${currentLocation.lon}, ${destination.lat}, ${destination.lon}); true;`
      );
    }
  }, [fitRouteNonce]);

  // Listen for iframe postMessage when running on Web
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const onWebMsg = (ev: MessageEvent) => {
      try {
        const msg = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
        if (msg?.type === "pinDestination" && typeof msg.lat === "number") {
          onPinDestination(msg.lat, msg.lon, msg.roadLabel);
        } else if (msg?.type === "unpinDestination") {
          onUnpinDestination?.();
        } else if (msg?.type === "selectArea" && typeof msg.area === "string") {
          onSelectArea(msg.area);
        }
      } catch {}
    };
    window.addEventListener("message", onWebMsg);
    return () => window.removeEventListener("message", onWebMsg);
  }, [onPinDestination, onUnpinDestination, onSelectArea]);

  const handleMessage = (event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data);
      if (msg.type === "pinDestination" && typeof msg.lat === "number") {
        onPinDestination(msg.lat, msg.lon, msg.roadLabel);
      } else if (msg.type === "unpinDestination") {
        onUnpinDestination?.();
      } else if (msg.type === "selectArea" && typeof msg.area === "string") {
        onSelectArea(msg.area);
      }
    } catch {
      // ignore malformed bridge message
    }
  };

  if (Platform.OS === "web") {
    return (
      <View style={styles.container}>
        <iframe
          ref={iframeRef}
          srcDoc={html}
          onLoad={pushStateToWebView}
          style={{ width: "100%", height: "100%", border: "none", background: "#F8F9FA" }}
          title="BigWarn Leaflet Map"
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <TypedWebView
        ref={webRef}
        originWhitelist={["*"]}
        source={{ html, baseUrl: "https://bigwarn.app" }}
        style={styles.webview}
        onLoadEnd={pushStateToWebView}
        onMessage={handleMessage}
        javaScriptEnabled
        domStorageEnabled
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#F8F9FA" },
  webview: { flex: 1, backgroundColor: "#F8F9FA" },
});
