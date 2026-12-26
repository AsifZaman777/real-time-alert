import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  AppState,
  FlatList,
  Image,
  Linking,
  Modal,
  PanResponder,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
  useWindowDimensions,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Location from "expo-location";
import { Ionicons, MaterialIcons } from "@expo/vector-icons";
import {
  API_BASE_URL,
  DHAKA_PRESETS,
  FEED_ACCESS_TOKEN,
} from "./src/config/api";
import {
  CitySummary,
  Coordinates,
  GoldAlert,
  LakehouseLayerStats,
  MapAlertResponse,
  RouteAlertResponse,
  VerifiedHeatmapZone,
} from "./src/types/alert";
import { OsmMapWebView, RouteRoadGeometry } from "./src/components/OsmMapWebView";
import {
  ensureScanPermissionsAsync,
  requestMultiRadioPermissionsAsync,
  scanNearbyBleCrowdAsync,
} from "./src/services/bleCrowdScanner";
import { findScanIssue, ScanIssue } from "./src/services/scanStatus";
import { VeracityMeter } from "./src/components/VeracityMeter";
import { AreaDetailModal } from "./src/components/AreaDetailModal";
import { HelpMenuModal } from "./src/components/HelpMenuModal";
import { I18nProvider, useI18n } from "./src/i18n";
import {
  DraggableBottomDrawer,
  PillChip,
  SegmentedControl,
  SurfaceCard,
  useResponsiveLayout,
} from "./src/components/ui/MobileUI";
import { formatNewsTimestamp } from "./src/services/notifications";

type DrawerSnap = "off" | "half" | "full";
type DrawerTab = "route" | "all";

const RISK_META: Record<
  string,
  {
    color: string;
    accent: string;
    bg: string;
    border: string;
    label: string;
    icon: "warning" | "checkmark-circle";
  }
> = {
  BLOCKED: {
    color: "#991B1B",
    accent: "#DC2626",
    bg: "rgba(254, 242, 242, 0.96)",
    border: "#FCA5A5",
    label: "ROUTE ANOMALY • REROUTE ADVISED",
    icon: "warning",
  },
  HIGH_RISK: {
    color: "#92400E",
    accent: "#D97706",
    bg: "rgba(255, 251, 235, 0.96)",
    border: "#FCD34D",
    label: "HIGH RISK ALONG ROUTE",
    icon: "warning",
  },
  CAUTION: {
    color: "#854D0E",
    accent: "#CA8A04",
    bg: "rgba(254, 252, 232, 0.96)",
    border: "#FDE047",
    label: "CAUTION ON ROUTE",
    icon: "warning",
  },
  CLEAR: {
    color: "#065F46",
    accent: "#059669",
    bg: "rgba(236, 253, 245, 0.96)",
    border: "#6EE7B7",
    label: "ROUTE CLEAR",
    icon: "checkmark-circle",
  },
};

function pointToSegmentDistKm(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number
): { distKm: number; snapLat: number; snapLon: number } {
  const cosLat = Math.cos(((aLat + bLat) * 0.5 * Math.PI) / 180);
  const kmPerDegLat = 111.32;
  const kmPerDegLon = 111.32 * cosLat;

  const bx = (bLon - aLon) * kmPerDegLon;
  const by = (bLat - aLat) * kmPerDegLat;
  const px = (pLon - aLon) * kmPerDegLon;
  const py = (pLat - aLat) * kmPerDegLat;

  const segLenSq = bx * bx + by * by;
  const t =
    segLenSq > 1e-8 ? Math.max(0, Math.min(1, (px * bx + py * by) / segLenSq)) : 0;
  const projX = t * bx;
  const projY = t * by;
  return {
    distKm: Math.hypot(px - projX, py - projY),
    snapLat: aLat + t * (bLat - aLat),
    snapLon: aLon + t * (bLon - aLon),
  };
}

function minDistanceToPolylineKm(
  lat: number,
  lon: number,
  poly: number[][]
): { distKm: number; snapLat: number; snapLon: number } {
  if (!poly || poly.length === 0) {
    return { distKm: 9999, snapLat: lat, snapLon: lon };
  }
  if (poly.length === 1) {
    return pointToSegmentDistKm(
      lat,
      lon,
      poly[0][0],
      poly[0][1],
      poly[0][0],
      poly[0][1]
    );
  }
  let best = { distKm: 9999, snapLat: poly[0][0], snapLon: poly[0][1] };
  for (let i = 0; i < poly.length - 1; i++) {
    const info = pointToSegmentDistKm(
      lat,
      lon,
      poly[i][0],
      poly[i][1],
      poly[i + 1][0],
      poly[i + 1][1]
    );
    if (info.distKm < best.distKm) {
      best = info;
    }
  }
  return best;
}

function BigWarnAppContent() {
  const { lang, toggleLang, t, tEvent } = useI18n();
  const layout = useResponsiveLayout();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isCompactPhone = layout.isSmallPhone || (windowWidth || 390) < 380;

  const [currentLocation, setCurrentLocation] = useState<Coordinates>(
    DHAKA_PRESETS.Dhanmondi
  );
  const [destination, setDestination] = useState<Coordinates | null>(null);
  const [todoText, setTodoText] = useState("");
  const [pinMode, setPinMode] = useState(false);

  const [routeAlerts, setRouteAlerts] = useState<GoldAlert[]>([]);
  const [allMapAlerts, setAllMapAlerts] = useState<GoldAlert[]>([]);
  const [riskLevel, setRiskLevel] = useState<string>("CLEAR");
  const [routeDistKm, setRouteDistKm] = useState<number>(0);
  const [routeDurationMin, setRouteDurationMin] = useState<number>(0);
  const [routeGeometry, setRouteGeometry] = useState<RouteRoadGeometry | null>(
    null
  );
  const [layers, setLayers] = useState<LakehouseLayerStats | null>(null);
  const [selectedCity, setSelectedCity] = useState<string>("ALL");
  const [availableCities, setAvailableCities] = useState<CitySummary[]>([]);
  const [streamStatus, setStreamStatus] = useState<"LIVE" | "SYNCING" | "OFFLINE">("SYNCING");
  const [isSyncing, setIsSyncing] = useState<boolean>(false);

  const [showAllOnMap, setShowAllOnMap] = useState<boolean>(true);
  const [showPlacesTray, setShowPlacesTray] = useState<boolean>(false);
  const [helpMenuOpen, setHelpOpen] = useState<boolean>(false);
  const [drawerSnap, setDrawerSnap] = useState<DrawerSnap>("off");
  const [drawerTab, setDrawerTab] = useState<DrawerTab>("all");
  const [selectedArea, setSelectedArea] = useState<string | null>(null);
  const [focusCoords, setFocusCoords] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    nonce: number;
  } | null>(null);
  const [fitRouteNonce, setFitRouteNonce] = useState<number>(0);
  const [bleHeatmaps, setBleHeatmaps] = useState<VerifiedHeatmapZone[]>([]);

  const lastPollSigRef = useRef<string>("");
  const deviceIdRef = useRef<string>(
    (() => {
      const c: any = Platform.constants || {};
      const hw = [
        Platform.OS,
        c.Brand || c.Manufacturer || "",
        c.Model || "",
        c.Release || String(Platform.Version || ""),
        Math.round(windowWidth || 390),
        Math.round(windowHeight || 840),
      ]
        .join("-")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "");
      let hash = 2166136261;
      for (let i = 0; i < hw.length; i++) {
        hash ^= hw.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const suffix = Math.abs(hash).toString(36).slice(0, 6);
      return `bw-${Platform.OS}-${suffix}`;
    })()
  );
  const hasRealGpsFixRef = useRef<boolean>(false);
  const currentLocationRef = useRef<Coordinates>(DHAKA_PRESETS.Dhanmondi);
  const gpsSpeedKmhRef = useRef<number>(0);
  const gpsAccuracyMRef = useRef<number>(18);
  const crowdSyncInFlightRef = useRef<boolean>(false);
  const watchSubRef = useRef<Location.LocationSubscription | null>(null);
  const watchStartingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const sendFailuresRef = useRef<number>(0);
  const [scanIssue, setScanIssue] = useState<ScanIssue | null>(null);
  const appStateRef = useRef<string>(AppState.currentState || "active");

  // Draggable Bottom Drawer Geometry & Gesture Physics
  const safeHeight = Math.max(windowHeight || 760, 560);
  const maxDrawerHeight = Math.round(safeHeight * 0.78);
  const halfDrawerHeight = Math.round(safeHeight * 0.46);
  const collapsedDrawerHeight = Platform.OS === "ios" ? 84 : 74;

  const offsetFull = 0;
  const offsetHalf = Math.max(80, maxDrawerHeight - halfDrawerHeight);
  const offsetOff = Math.max(180, maxDrawerHeight - collapsedDrawerHeight);

  const translateY = useRef(new Animated.Value(offsetOff)).current;
  const currentOffsetRef = useRef<number>(offsetOff);
  const dragStartYRef = useRef<number>(offsetOff);
  const snapRef = useRef<DrawerSnap>("off");

  const snapDrawerTo = useCallback(
    (target: DrawerSnap) => {
      const toVal =
        target === "full"
          ? offsetFull
          : target === "half"
          ? offsetHalf
          : offsetOff;
      snapRef.current = target;
      currentOffsetRef.current = toVal;
      setDrawerSnap(target);
      Animated.spring(translateY, {
        toValue: toVal,
        useNativeDriver: true,
        damping: 22,
        stiffness: 210,
        mass: 0.85,
      }).start();
    },
    [offsetFull, offsetHalf, offsetOff, translateY]
  );

  // Keep resting position aligned if screen dimensions change
  useEffect(() => {
    const toVal =
      snapRef.current === "full"
        ? offsetFull
        : snapRef.current === "half"
        ? offsetHalf
        : offsetOff;
    currentOffsetRef.current = toVal;
    translateY.setValue(toVal);
  }, [offsetFull, offsetHalf, offsetOff, translateY]);

  const drawerPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
          translateY.stopAnimation((val) => {
            dragStartYRef.current = val;
          });
        },
        onPanResponderMove: (_, g) => {
          const next = Math.max(
            offsetFull,
            Math.min(offsetOff, dragStartYRef.current + g.dy)
          );
          translateY.setValue(next);
        },
        onPanResponderRelease: (_, g) => {
          // Tap on handle area toggles open / off
          if (Math.abs(g.dy) < 6 && Math.abs(g.dx) < 6) {
            if (snapRef.current === "off") {
              snapDrawerTo("half");
            } else {
              snapDrawerTo("off");
            }
            return;
          }

          const endY = Math.max(
            offsetFull,
            Math.min(offsetOff, dragStartYRef.current + g.dy)
          );

          // Fast downward swipe -> drag to off (or half if coming from full)
          if (g.vy > 0.5) {
            if (snapRef.current === "full" && endY < offsetHalf && g.vy < 1.2) {
              snapDrawerTo("half");
            } else {
              snapDrawerTo("off");
            }
            return;
          }

          // Fast upward swipe -> open to half or full
          if (g.vy < -0.5) {
            if (snapRef.current === "off" && endY > offsetHalf * 0.65) {
              snapDrawerTo("half");
            } else {
              snapDrawerTo("full");
            }
            return;
          }

          // Snap to nearest resting point
          const dFull = Math.abs(endY - offsetFull);
          const dHalf = Math.abs(endY - offsetHalf);
          const dOff = Math.abs(endY - offsetOff);
          if (dFull <= dHalf && dFull <= dOff) {
            snapDrawerTo("full");
          } else if (dHalf <= dOff) {
            snapDrawerTo("half");
          } else {
            snapDrawerTo("off");
          }
        },
      }),
    [offsetFull, offsetHalf, offsetOff, snapDrawerTo, translateY]
  );

  const applyPositionSample = useCallback(
    (pos: Location.LocationObject, flyTo: boolean = false) => {
      const firstFix = !hasRealGpsFixRef.current;
      hasRealGpsFixRef.current = true;
      const rawSpeedMs = pos.coords.speed;
      if (typeof rawSpeedMs === "number" && rawSpeedMs >= 0) {
        gpsSpeedKmhRef.current = Math.round(rawSpeedMs * 3.6 * 10) / 10;
      }
      if (typeof pos.coords.accuracy === "number" && pos.coords.accuracy > 0) {
        gpsAccuracyMRef.current = Math.round(pos.coords.accuracy * 10) / 10;
      }
      const next = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        label: "My Location",
      };
      currentLocationRef.current = next;
      setCurrentLocation(next);
      if (firstFix) {
        setTimeout(() => {
          syncCrowdTelemetryRef.current?.();
        }, 0);
      }
      if (flyTo) {
        setFocusCoords({
          lat: next.lat,
          lon: next.lon,
          zoom: 15,
          nonce: Date.now(),
        });
      }
      return next;
    },
    []
  );

  const handleLocateMe = useCallback(
    async (flyTo: boolean = true) => {
      try {
        if (Platform.OS === "android") {
          await ensureScanPermissionsAsync();
          const current = await Location.getForegroundPermissionsAsync();
          if (flyTo && current.status !== "granted") {
            await requestMultiRadioPermissionsAsync();
          }
        }
        const { status } =
          Platform.OS === "android"
            ? await Location.getForegroundPermissionsAsync()
            : await Location.requestForegroundPermissionsAsync();
        if (status !== "granted") {
          if (flyTo) {
            setFocusCoords({
              lat: currentLocation.lat,
              lon: currentLocation.lon,
              zoom: 14,
              nonce: Date.now(),
            });
          }
          return null;
        }
        const lastKnown = await Location.getLastKnownPositionAsync({
          maxAge: 600000,
        }).catch(() => null);
        if (lastKnown) {
          applyPositionSample(lastKnown, flyTo);
        }
        const pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        });
        return applyPositionSample(pos, flyTo);
      } catch {
        if (flyTo && !hasRealGpsFixRef.current) {
          setFocusCoords({
            lat: currentLocation.lat,
            lon: currentLocation.lon,
            zoom: 14,
            nonce: Date.now(),
          });
        }
        return null;
      }
    },
    [applyPositionSample, currentLocation.lat, currentLocation.lon]
  );

  // Safe to call repeatedly: starts tracking as soon as location is allowed and switched on.
  const ensureLocationWatch = useCallback(async () => {
    if (watchSubRef.current || watchStartingRef.current) return;
    watchStartingRef.current = true;
    try {
      const { status } = await Location.getForegroundPermissionsAsync();
      if (status !== "granted" || !mountedRef.current) return;
      const sub = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 5000,
          distanceInterval: 2,
        },
        (pos) => {
          if (mountedRef.current) applyPositionSample(pos, false);
        }
      );
      if (mountedRef.current) watchSubRef.current = sub;
      else sub.remove();
    } catch {
      // Location is switched off; the crowd loop tries again.
    } finally {
      watchStartingRef.current = false;
    }
  }, [applyPositionSample]);

  useEffect(() => {
    mountedRef.current = true;
    handleLocateMe(false);
    return () => {
      mountedRef.current = false;
      try {
        watchSubRef.current?.remove();
      } catch {}
      watchSubRef.current = null;
    };
  }, []);

  const handleFixScanIssue = useCallback(async () => {
    try {
      if (scanIssue === "locationOff") {
        await Linking.sendIntent("android.settings.LOCATION_SOURCE_SETTINGS");
      } else if (scanIssue === "bluetoothOff") {
        await Linking.sendIntent("android.settings.BLUETOOTH_SETTINGS");
      } else if (scanIssue === "locationPermission" || scanIssue === "nearbyPermission") {
        await requestMultiRadioPermissionsAsync();
        const { status } = await Location.getForegroundPermissionsAsync();
        const snap = await scanNearbyBleCrowdAsync(gpsSpeedKmhRef.current);
        // Android stops showing the dialog after two refusals; only Settings works then.
        if (status !== "granted" || !snap.hasBlePerm) await Linking.openSettings();
      }
    } catch {
      Linking.openSettings().catch(() => {});
    }
    syncCrowdTelemetryRef.current?.();
  }, [scanIssue]);

  const syncCrowdTelemetry = useCallback(async () => {
    if (crowdSyncInFlightRef.current) return;
    crowdSyncInFlightRef.current = true;
    // Wait for the permission dialog before the 8 s limit starts.
    await ensureScanPermissionsAsync().catch(() => {});
    ensureLocationWatch();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      let activeLoc = currentLocationRef.current;
      if (!hasRealGpsFixRef.current && Platform.OS !== "web") {
        try {
          const perm = await Location.getForegroundPermissionsAsync();
          if (perm.status === "granted") {
            const quickPos = await Location.getLastKnownPositionAsync({ maxAge: 900000 }).catch(() => null);
            if (quickPos) {
              activeLoc = applyPositionSample(quickPos, false);
            }
          }
        } catch {}
      }

      const headers: Record<string, string> = {};
      if (FEED_ACCESS_TOKEN) {
        headers.Authorization = `Bearer ${FEED_ACCESS_TOKEN}`;
      }

      const bleScan = await scanNearbyBleCrowdAsync(gpsSpeedKmhRef.current);
      let appliedFromPing = false;

      if (hasRealGpsFixRef.current && Platform.OS !== "web") {
        const pingBody = {
          device_id: deviceIdRef.current,
          device_label: `BigWarn ${Platform.OS.toUpperCase()} (${deviceIdRef.current.slice(-4)})`,
          lat: activeLoc.lat,
          lon: activeLoc.lon,
          speed_kmh: gpsSpeedKmhRef.current,
          accuracy_m: gpsAccuracyMRef.current,
          ble_count: bleScan.bleCount,
          ble_static_count: bleScan.bleStaticCount,
          ble_moving_count: bleScan.bleMovingCount,
          bt_classic_count: bleScan.btClassicCount,
          wifi_mobile_count: bleScan.wifiMobileCount,
          wifi_hotspot_count: bleScan.wifiHotspotCount,
          wifi_p2p_count: bleScan.wifiP2pCount,
          wifi_lan_count: bleScan.wifiLanPeerCount,
          wifi_ap_count: bleScan.wifiFixedApCount,
          filtered_routers_count: bleScan.filteredRoutersCount,
          filtered_audio_count: bleScan.filteredAudioCount,
          filtered_other_count: bleScan.filteredOtherCount,
          detected_models: bleScan.detectedModels,
          wifi_static_count: bleScan.wifiStaticCount,
          wifi_moving_count: bleScan.wifiMovingCount,
          cell_rsrp_dbm: bleScan.cellRsrpDbm,
          cell_rsrq_db: bleScan.cellRsrqDb,
          cell_load_percent: bleScan.cellLoadPercent,
          cell_tower_count: bleScan.cellTowerCount,
          cell_network_type: bleScan.cellNetworkType,
          avg_rssi_dbm: bleScan.avgRssiDbm,
          scan_radius_m: bleScan.scanRadiusM,
          network_type: bleScan.scannerMode,
        };
        try {
          const pingRes = await fetch(`${API_BASE_URL}/api/v1/crowd/ping`, {
            method: "POST",
            signal: controller.signal,
            headers: {
              ...headers,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(pingBody),
          });
          sendFailuresRef.current = pingRes.ok ? 0 : sendFailuresRef.current + 1;
          if (pingRes.ok) {
            const pData = await pingRes.json().catch(() => null);
            if (pData?.snapshot && Array.isArray(pData.snapshot.heatmaps)) {
              setBleHeatmaps(pData.snapshot.heatmaps);
              appliedFromPing = true;
            }
          }
        } catch {
          sendFailuresRef.current += 1;
        }
      }

      if (Platform.OS === "android" && bleScan.diagStatus !== "NATIVE_MODULE_UNAVAILABLE") {
        const perm = await Location.getForegroundPermissionsAsync().catch(() => null);
        setScanIssue(
          findScanIssue({
            locationGranted: perm?.status === "granted",
            locationOn: bleScan.isLocationEnabled,
            hasFix: hasRealGpsFixRef.current,
            sendFailures: sendFailuresRef.current,
            hasBlePerm: bleScan.hasBlePerm,
            bluetoothOn: bleScan.isBtEnabled,
          })
        );
      }

      if (!appliedFromPing) {
        const hRes = await fetch(`${API_BASE_URL}/api/v1/crowd/heatmap`, {
          signal: controller.signal,
          headers,
        }).catch(() => null);
        if (hRes && hRes.ok) {
          const hData = await hRes.json().catch(() => null);
          if (hData && Array.isArray(hData.heatmaps)) {
            setBleHeatmaps(hData.heatmaps);
          }
        }
      }
    } catch {
    } finally {
      clearTimeout(timeoutId);
      crowdSyncInFlightRef.current = false;
    }
  }, [applyPositionSample, ensureLocationWatch]);

  const syncCrowdTelemetryRef = useRef<() => Promise<void>>(syncCrowdTelemetry);
  syncCrowdTelemetryRef.current = syncCrowdTelemetry;

  const fetchAlerts = useCallback(
    async (manualSync: boolean = false) => {
      if (manualSync) {
        setIsSyncing(true);
        syncCrowdTelemetry();
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      try {
        let activeLat = currentLocation.lat;
        let activeLon = currentLocation.lon;

        if (!hasRealGpsFixRef.current && Platform.OS !== "web") {
          try {
            const perm = await Location.getForegroundPermissionsAsync();
            if (perm.status === "granted") {
              const quickPos =
                (await Location.getLastKnownPositionAsync({ maxAge: 900000 }).catch(() => null)) ||
                (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }).catch(() => null));
              if (quickPos) {
                const updated = applyPositionSample(quickPos, false);
                activeLat = updated.lat;
                activeLon = updated.lon;
              }
            }
          } catch {}
        }

        const headers: Record<string, string> = {};
        if (FEED_ACCESS_TOKEN) {
          headers.Authorization = `Bearer ${FEED_ACCESS_TOKEN}`;
        }

        const isActualPlaceName = (area?: string) =>
          Boolean(area && /^[A-Za-z0-9\s.'()-]+$/.test(area) && area !== "Dhaka (General)");

        if (!destination) {
          const mapRes = await fetch(
            `${API_BASE_URL}/api/v1/alerts/map?date=latest&city=${encodeURIComponent(selectedCity)}`,
            { signal: controller.signal, headers }
          );
          if (!mapRes.ok) {
            setStreamStatus("OFFLINE");
            return;
          }
          const mapData: MapAlertResponse = await mapRes.json();
          const cleanMapAlerts = (mapData.alerts || []).filter((a) =>
            isActualPlaceName(a.area)
          );
          const pollSig = [
            selectedCity,
            activeLat.toFixed(4),
            activeLon.toFixed(4),
            "NO_DEST",
            cleanMapAlerts.map((a) => `${a.cluster_id}:${a.last_updated}`).join(","),
          ].join("|");

          setStreamStatus("LIVE");
          if (pollSig !== lastPollSigRef.current || manualSync) {
            lastPollSigRef.current = pollSig;
            setRouteAlerts([]);
            setRiskLevel("CLEAR");
            setRouteDistKm(0);
            setRouteDurationMin(0);
            setRouteGeometry(null);
            setAllMapAlerts(cleanMapAlerts);
            setLayers(mapData.layers);
            if (mapData.available_cities) {
              setAvailableCities(
                mapData.available_cities.filter((c) => isActualPlaceName(c.city))
              );
            }
          }
          return;
        }

        const routeParams = new URLSearchParams({
          date: "latest",
          cur_lat: String(activeLat),
          cur_lon: String(activeLon),
          dest_lat: String(destination.lat),
          dest_lon: String(destination.lon),
          todo: todoText,
          radius_km: "2.5",
          include_map: "1",
          city: selectedCity,
        });

        const routeRes = await fetch(
          `${API_BASE_URL}/api/v1/alerts/route?${routeParams.toString()}`,
          { signal: controller.signal, headers }
        );

        if (!routeRes.ok) {
          setStreamStatus("OFFLINE");
          return;
        }

        const routeData: RouteAlertResponse = await routeRes.json();
        let mapAlerts = routeData.map_alerts;
        if (!mapAlerts) {
          const mapRes = await fetch(
            `${API_BASE_URL}/api/v1/alerts/map?date=latest&city=${encodeURIComponent(selectedCity)}`,
            { signal: controller.signal, headers }
          );
          if (mapRes.ok) {
            const mapData: MapAlertResponse = await mapRes.json();
            mapAlerts = mapData.alerts || [];
          }
        }

        const nextRouteAlerts = (routeData.route_alerts || []).filter((a) =>
          isActualPlaceName(a.area)
        );
        const cleanMapAlerts = (mapAlerts || []).filter((a) =>
          isActualPlaceName(a.area)
        );

        const pollSig = [
          selectedCity,
          activeLat.toFixed(4),
          activeLon.toFixed(4),
          destination.lat.toFixed(4),
          destination.lon.toFixed(4),
          routeData.route_risk_level,
          routeData.route?.route_distance_km,
          nextRouteAlerts.map((a) => `${a.cluster_id}:${a.last_updated}`).join(","),
          cleanMapAlerts.length,
        ].join("|");

        setStreamStatus("LIVE");

        if (pollSig !== lastPollSigRef.current || manualSync) {
          lastPollSigRef.current = pollSig;
          setRouteAlerts(nextRouteAlerts);
          setRiskLevel(routeData.route_risk_level || "CLEAR");
          setRouteDistKm(routeData.route?.route_distance_km || 0);
          setRouteDurationMin(routeData.route?.duration_min || 0);
          setRouteGeometry({
            polyline: routeData.route?.polyline,
            alt_polyline: routeData.route?.alt_polyline,
            route_distance_km: routeData.route?.route_distance_km,
            duration_min: routeData.route?.duration_min,
            road_names: routeData.route?.road_names,
            danger_segments: (routeData.route?.danger_segments || []).filter((d) =>
              isActualPlaceName(d.area)
            ),
          });
          setAllMapAlerts(cleanMapAlerts);
          setLayers(routeData.layers);
          if (routeData.available_cities) {
            setAvailableCities(
              routeData.available_cities.filter((c) => isActualPlaceName(c.city))
            );
          }
        }
      } catch {
        setStreamStatus("OFFLINE");
      } finally {
        clearTimeout(timeoutId);
        if (manualSync) {
          setIsSyncing(false);
        }
      }
    },
    [currentLocation, destination, todoText, selectedCity]
  );

  useEffect(() => {
    fetchAlerts(false);
    const timer = setInterval(() => {
      if (appStateRef.current === "active") fetchAlerts(false);
    }, 6000);
    return () => clearInterval(timer);
  }, [fetchAlerts]);

  // Dedicated real-time 2.5s multi-radio crowd telemetry loop (decoupled from route/news polling)
  useEffect(() => {
    syncCrowdTelemetry();
    const crowdTimer = setInterval(() => {
      if (appStateRef.current === "active") {
        syncCrowdTelemetry();
      }
    }, 2500);
    const sub = AppState.addEventListener("change", (nextState) => {
      appStateRef.current = nextState;
      if (nextState === "active") {
        syncCrowdTelemetry();
        fetchAlerts(false);
      }
    });
    return () => {
      clearInterval(crowdTimer);
      sub.remove();
    };
  }, [syncCrowdTelemetry, fetchAlerts]);

  const handleSelectPresetDest = (name: string) => {
    const preset = DHAKA_PRESETS[name];
    if (!preset) return;
    setDestination(preset);
    setTodoText(name);
    setPinMode(false);
    setShowPlacesTray(false);
    setDrawerTab("route");
    setFitRouteNonce((n) => n + 1);
  };

  const handleMapPin = (lat: number, lon: number) => {
    try {
      Vibration.vibrate(40);
    } catch {}
    let nearestLabel = "";
    let bestD = 999;
    Object.entries(DHAKA_PRESETS).forEach(([name, c]) => {
      const d = Math.hypot(c.lat - lat, c.lon - lon) * 111;
      if (d < bestD) {
        bestD = d;
        nearestLabel = name;
      }
    });
    const pinLabel =
      bestD <= 1.8 && nearestLabel
        ? `Pin near ${nearestLabel}`
        : `Pinned (${lat.toFixed(3)}, ${lon.toFixed(3)})`;

    setDestination({ lat, lon, label: pinLabel });
    setTodoText(pinLabel);
    setPinMode(false);
    setDrawerTab("route");
  };

  const handleUnpin = useCallback(() => {
    setDestination(null);
    setTodoText("");
    setPinMode(false);
    setShowAllOnMap(true);
    setRouteAlerts([]);
    setRouteDistKm(0);
    setRouteDurationMin(0);
    setRouteGeometry(null);
    setRiskLevel("CLEAR");
    setDrawerTab("all");
    lastPollSigRef.current = "";
  }, []);

  const handleFocusArea = (name: string) => {
    const preset = DHAKA_PRESETS[name];
    if (!preset) return;
    setFocusCoords({ lat: preset.lat, lon: preset.lon, zoom: 14, nonce: Date.now() });
  };

  const handleSelectCity = (city: string, lat?: number, lon?: number) => {
    setSelectedCity(city);
    if (city === "ALL") {
      setFocusCoords({ lat: 23.78, lon: 90.38, zoom: 7, nonce: Date.now() });
    } else if (lat && lon) {
      setFocusCoords({
        lat,
        lon,
        zoom: city.toLowerCase() === "dhaka" ? 12 : 11,
        nonce: Date.now(),
      });
    }
  };

  const enrichedAllMapAlerts = useMemo(() => allMapAlerts, [allMapAlerts]);

  // Ensure every RECENT (<= 3h) map alert geometrically intercepted by the route (<= 1.35 km) is included in route alerts
  const sortedRouteAlerts = useMemo(() => {
    if (!destination) return [];
    const poly =
      routeGeometry?.polyline && routeGeometry.polyline.length >= 2
        ? routeGeometry.polyline
        : [
            [currentLocation.lat, currentLocation.lon],
            [destination.lat, destination.lon],
          ];
    const byKey = new Map<string, GoldAlert>();

    const isAlertRecent3h = (a: GoldAlert) =>
      typeof a.is_recent_3h === "boolean"
        ? a.is_recent_3h
        : (a.age_minutes ?? 9999) <= 180;

    routeAlerts.forEach((a) => {
      if (!isAlertRecent3h(a)) return;
      byKey.set(`${a.area}:${a.event_type}`, { ...a, on_route: true });
    });

    enrichedAllMapAlerts.forEach((a) => {
      if (!isAlertRecent3h(a)) return;
      const k = `${a.area}:${a.event_type}`;
      const proj = minDistanceToPolylineKm(a.lat, a.lon, poly);
      if (proj.distKm <= 1.35 || byKey.has(k)) {
        const prev = byKey.get(k);
        byKey.set(k, {
          ...(prev || a),
          ...a,
          on_route: true,
          distance_to_route_km: Number(proj.distKm.toFixed(2)),
          affected_road: (prev?.affected_road || a.affected_road || `${a.area} Road`),
        });
      }
    });

    return Array.from(byKey.values()).sort((a, b) => {
      const tsA =
        a.articles?.[0]?.published ||
        a.articles?.[0]?.ingested_at ||
        a.last_updated ||
        "";
      const tsB =
        b.articles?.[0]?.published ||
        b.articles?.[0]?.ingested_at ||
        b.last_updated ||
        "";
      return tsB.localeCompare(tsA);
    });
  }, [
    routeAlerts,
    enrichedAllMapAlerts,
    routeGeometry,
    currentLocation,
    destination,
  ]);

  const sortedAllAlerts = useMemo(() => {
    return [...enrichedAllMapAlerts].sort((a, b) => {
      const tsA =
        a.articles?.[0]?.published ||
        a.articles?.[0]?.ingested_at ||
        a.last_updated ||
        "";
      const tsB =
        b.articles?.[0]?.published ||
        b.articles?.[0]?.ingested_at ||
        b.last_updated ||
        "";
      return tsB.localeCompare(tsA);
    });
  }, [enrichedAllMapAlerts]);

  const routeAlertIds = useMemo(
    () => new Set(sortedRouteAlerts.map((a) => a.cluster_id)),
    [sortedRouteAlerts]
  );

  const visibleMapAlerts =
    !destination || showAllOnMap ? enrichedAllMapAlerts : sortedRouteAlerts;
  const activeDrawerAlerts =
    drawerTab === "route" ? sortedRouteAlerts : sortedAllAlerts;

  const selectedAreaAlerts = useMemo(() => {
    if (!selectedArea) return [];
    const routeSet = routeAlertIds;
    return enrichedAllMapAlerts
      .filter((a) => a.area === selectedArea)
      .map((a) => ({ ...a, on_route: routeSet.has(a.cluster_id) }))
      .sort((a, b) => {
        const tsA =
          a.articles?.[0]?.published ||
          a.articles?.[0]?.ingested_at ||
          a.last_updated ||
          "";
        const tsB =
          b.articles?.[0]?.published ||
          b.articles?.[0]?.ingested_at ||
          b.last_updated ||
          "";
        return tsB.localeCompare(tsA);
      });
  }, [selectedArea, enrichedAllMapAlerts, routeAlertIds]);

  const effectiveRiskLevel = useMemo(() => {
    if (
      sortedRouteAlerts.some((a) =>
        ["blockade", "strike", "gunfire", "murder", "fire", "clash"].includes(
          a.event_type
        )
      )
    ) {
      return "BLOCKED";
    }
    if (sortedRouteAlerts.some((a) => a.severity === "CRITICAL")) {
      return "HIGH_RISK";
    }
    if (sortedRouteAlerts.length > 0) {
      return "CAUTION";
    }
    return riskLevel || "CLEAR";
  }, [sortedRouteAlerts, riskLevel]);

  const riskMeta = RISK_META[effectiveRiskLevel] || RISK_META.CLEAR;
  const riskShortLabel = !destination
    ? t("radarActive")
    : effectiveRiskLevel === "BLOCKED"
    ? t("riskBlocked")
    : effectiveRiskLevel === "HIGH_RISK"
    ? t("riskHigh")
    : effectiveRiskLevel === "CAUTION"
    ? t("riskCaution")
    : t("riskClear");
  const topRouteAlert = sortedRouteAlerts[0] || null;
  const advisoryText = !destination
    ? `${t("noDestSummary")} (${allMapAlerts.length})`
    : topRouteAlert
    ? `${t("avoidRoad")}: ${topRouteAlert.affected_road || topRouteAlert.area} (${tEvent(topRouteAlert.event_type)})`
    : t("routeClearSummary");

  const statusColor =
    streamStatus === "LIVE"
      ? "#059669"
      : streamStatus === "SYNCING"
      ? "#0284C7"
      : "#E11D48";

  const listBottomPadding =
    drawerSnap === "half"
      ? offsetHalf + 24
      : drawerSnap === "full"
      ? 28
      : offsetOff;

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />

      {/* Full-Screen Google-Maps-Style White Map Canvas */}
      <View style={StyleSheet.absoluteFill}>
        <OsmMapWebView
          currentLocation={currentLocation}
          destination={destination}
          todoText={todoText}
          alerts={visibleMapAlerts}
          bleHeatmaps={bleHeatmaps}
          routeAlertIds={routeAlertIds}
          routeGeometry={routeGeometry}
          focusCoords={focusCoords}
          fitRouteNonce={fitRouteNonce}
          pinMode={pinMode}
          onPinDestination={handleMapPin}
          onUnpinDestination={handleUnpin}
          onSelectArea={(area) => setSelectedArea(area)}
        />
      </View>

      {/* Clean, Uncongested Top Floating Navigation Card */}
      <SafeAreaView
        style={[
          styles.topOverlay,
          {
            top: layout.safeTop,
            left: layout.horizontalMargin,
            right: layout.horizontalMargin,
            maxWidth: layout.maxCardWidth,
            alignSelf: "center",
            width: "100%",
          },
        ]}
        pointerEvents="box-none"
      >
        <SurfaceCard compact>
          {/* Compact Header: Hamburger Help Menu + Brand + Dot | Lang Switcher + Sync + Places */}
          <View style={styles.headerRow}>
            <View style={styles.brandRow}>
              <TouchableOpacity
                onPress={() => setHelpOpen(true)}
                style={styles.menuBtn}
                accessibilityLabel="Open menu and help"
              >
                <Ionicons name="menu" size={20} color="#0F172A" />
              </TouchableOpacity>
              <Image source={require("./assets/brand-mark.png")} style={styles.brandMark} />
              <Text style={styles.brand}>{t("appName")}</Text>
              <View style={[styles.liveDot, { backgroundColor: statusColor }]} />
            </View>

            <View style={styles.headerActions}>
              <TouchableOpacity
                onPress={toggleLang}
                style={styles.langSwitchPill}
                accessibilityLabel="Switch language"
              >
                <Text style={[styles.langSwitchOpt, lang === "en" && styles.langSwitchOptActive]}>
                  EN
                </Text>
                <Text style={styles.langSep}>/</Text>
                <Text style={[styles.langSwitchOpt, lang === "bn" && styles.langSwitchOptActive]}>
                  বাং
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => fetchAlerts(true)}
                disabled={isSyncing}
                style={styles.iconActionBtn}
                accessibilityLabel="Refresh"
              >
                {isSyncing ? (
                  <ActivityIndicator size="small" color="#1A73E8" />
                ) : (
                  <Ionicons name="refresh" size={15} color="#1A73E8" />
                )}
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => setShowPlacesTray((v) => !v)}
                style={[styles.placesBtn, showPlacesTray && styles.placesBtnActive]}
                accessibilityLabel="Toggle places"
              >
                <Text style={[styles.placesBtnText, showPlacesTray && styles.placesBtnTextActive]}>
                  {t("filters")}
                </Text>
                <Ionicons
                  name={showPlacesTray ? "chevron-up" : "chevron-down"}
                  size={13}
                  color={showPlacesTray ? "#1D4ED8" : "#475569"}
                />
              </TouchableOpacity>
            </View>
          </View>

          {/* Search Input + Explicit Pin / Unpin Controls */}
          <View style={styles.todoRow}>
            <View style={styles.inputWrap}>
              <Ionicons name="search-outline" size={15} color="#1A73E8" />
              <TextInput
                style={styles.todoInput}
                value={todoText}
                onChangeText={setTodoText}
                placeholder={t("searchPlaceholder")}
                placeholderTextColor="#94A3B8"
              />
              {(todoText.length > 0 || destination !== null) && (
                <TouchableOpacity
                  onPress={handleUnpin}
                  style={styles.clearInputBtn}
                  accessibilityLabel="Clear destination pin"
                >
                  <Ionicons name="close-circle" size={15} color="#94A3B8" />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity
              onPress={() => setPinMode((p) => !p)}
              style={[styles.pinBtn, pinMode && styles.pinBtnActive]}
            >
              <Ionicons
                name={pinMode ? "close" : "location"}
                size={14}
                color={pinMode ? "#FFFFFF" : "#EA4335"}
              />
              <Text style={[styles.pinBtnText, pinMode && styles.pinBtnTextActive]}>
                {pinMode ? t("cancelPin") : t("pin")}
              </Text>
            </TouchableOpacity>
            {destination !== null && !pinMode && (
              <TouchableOpacity
                onPress={handleUnpin}
                style={styles.unpinBtn}
                accessibilityLabel="Remove pin from map"
              >
                <Ionicons name="close-circle-outline" size={14} color="#DC2626" />
                <Text style={styles.unpinBtnText}>{t("unpin")}</Text>
              </TouchableOpacity>
            )}
          </View>

          {/* Expandable City & Quick Destination Tray (collapsed by default to avoid clutter) */}
          {showPlacesTray && (
            <>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.chipScroll}
              >
                <PillChip
                  label={`${t("allBangladesh")} (${allMapAlerts.length})`}
                  active={selectedCity === "ALL"}
                  activeTone="blue"
                  onPress={() => handleSelectCity("ALL")}
                />
                {availableCities.map((c) => (
                  <PillChip
                    key={c.city}
                    label={`${c.city} (${c.alert_count})`}
                    active={selectedCity === c.city}
                    activeTone="blue"
                    onPress={() => handleSelectCity(c.city, c.lat, c.lon)}
                  />
                ))}
              </ScrollView>

              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.chipScroll}
              >
                {[
                  "Motijheel",
                  "Mirpur-10",
                  "Shahbagh",
                  "Uttara",
                  "Gulshan",
                  "Farmgate",
                  "Dhanmondi",
                ].map((name) => (
                  <PillChip
                    key={name}
                    label={name}
                    icon="navigate"
                    active={destination?.label === name}
                    activeTone="green"
                    onPress={() => handleSelectPresetDest(name)}
                  />
                ))}
              </ScrollView>
            </>
          )}
        </SurfaceCard>

        {/* Says why this phone is not scanning, because the crowd circle needs its own scans */}
        {scanIssue && (
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={handleFixScanIssue}
            style={[styles.advisoryPill, styles.scanIssuePill]}
          >
            <View style={styles.advisorySingleRow}>
              <Ionicons name="warning" size={14} color="#B45309" />
              <Text style={styles.scanIssueText}>{t(`scan_${scanIssue}`)}</Text>
            </View>
          </TouchableOpacity>
        )}

        {/* Active Pin-Mode Instruction Pill OR Concise Single-Line Advisory Strip */}
        {pinMode ? (
          <View style={styles.pinBanner}>
            <Ionicons name="locate" size={15} color="#FFFFFF" />
            <Text style={styles.pinBannerText} numberOfLines={1}>
              {t("pinModeBanner")}
            </Text>
            <TouchableOpacity onPress={() => setPinMode(false)} style={styles.pinBannerCancel}>
              <Text style={styles.pinBannerCancelText}>{t("cancelPin")}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity
            activeOpacity={0.9}
            onPress={() => {
              if (topRouteAlert) {
                setSelectedArea(topRouteAlert.area);
              } else {
                if (!destination) setDrawerTab("all");
                snapDrawerTo(drawerSnap === "off" ? "half" : "off");
              }
            }}
            style={[
              styles.advisoryPill,
              { backgroundColor: riskMeta.bg, borderColor: riskMeta.border },
            ]}
          >
            <View style={styles.advisorySingleRow}>
              <Ionicons name={riskMeta.icon} size={14} color={riskMeta.accent} />
              <Text style={[styles.advisoryTitle, { color: riskMeta.color }]}>
                {riskShortLabel}
                {routeDistKm > 0 ? ` • ${routeDistKm} km` : ""}
              </Text>
              <Text style={styles.advisorySep}>—</Text>
              <Text style={styles.advisoryBodyCompact} numberOfLines={1}>
                {advisoryText}
              </Text>
            </View>
          </TouchableOpacity>
        )}
      </SafeAreaView>

      {/* Bottom-Right Map Floating Actions (Essential only) */}
      <View
        style={[
          styles.mapActionStack,
          drawerSnap === "half" && styles.mapActionStackHalf,
          drawerSnap === "full" && styles.mapActionStackHidden,
        ]}
        pointerEvents="box-none"
      >
        <TouchableOpacity
          onPress={() => handleLocateMe(true)}
          style={styles.locateBtn}
          accessibilityLabel="Center on my current location"
        >
          <MaterialIcons name="my-location" size={21} color="#1A73E8" />
        </TouchableOpacity>

        {destination !== null && (
          <TouchableOpacity
            onPress={() => setFitRouteNonce((n) => n + 1)}
            style={styles.mapPillBtn}
          >
            <MaterialIcons name="route" size={14} color="#1A73E8" />
            <Text style={styles.mapPillText}>{t("fitRoute")}</Text>
          </TouchableOpacity>
        )}

        {destination !== null && (
          <TouchableOpacity
            onPress={() => setShowAllOnMap((v) => !v)}
            style={styles.mapPillBtn}
          >
            <Ionicons name="layers-outline" size={14} color="#475569" />
            <Text style={styles.mapPillText}>
              {showAllOnMap ? t("allAreas") : t("routeOnly")}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Gesture-Driven Draggable Bottom Drawer */}
      <DraggableBottomDrawer
        snap={drawerSnap}
        onSnapChange={(next) => {
          snapRef.current = next;
          setDrawerSnap(next);
        }}
        maxHeight={layout.drawerFullHeight}
        halfHeight={layout.drawerHalfHeight}
        collapsedHeight={layout.drawerCollapsedHeight}
        maxWidth={layout.isTablet ? layout.maxCardWidth : undefined}
        title={
          destination
            ? `${sortedRouteAlerts.length} ${t("drawerRouteAlerts")}`
            : `${sortedAllAlerts.length} ${t("drawerAllAlerts")}`
        }
        badgeText={`${allMapAlerts.length} ${t("drawerAcrossMap")}`}
        subtitle={
          drawerSnap === "off"
            ? t("drawerHintClosed")
            : t("drawerHintOpen")
        }
      >
        <View style={styles.drawerTabsRow}>
          <SegmentedControl
            options={[
              {
                id: "route",
                label: `${t("tabOnRoute")} (${sortedRouteAlerts.length})`,
              },
              {
                id: "all",
                label: `${t("tabAllPlaces")} (${sortedAllAlerts.length})`,
              },
            ]}
            activeId={drawerTab}
            onSelect={(id) => setDrawerTab(id as DrawerTab)}
          />
        </View>

        <FlatList
          data={activeDrawerAlerts}
          keyExtractor={(item) => item.cluster_id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: listBottomPadding }}
          ListEmptyComponent={
            <View style={styles.emptyFeedBox}>
              <Ionicons
                name="checkmark-circle-outline"
                size={28}
                color="#10B981"
              />
              <Text style={styles.emptyFeedTitle}>
                {drawerTab === "route" ? t("emptyRouteTitle") : t("emptyAllTitle")}
              </Text>
              <Text style={styles.emptyFeed}>
                {drawerTab === "route" ? t("emptyRouteDesc") : t("emptyAllDesc")}
              </Text>
              {drawerTab === "route" && sortedAllAlerts.length > 0 && (
                <TouchableOpacity
                  onPress={() => setDrawerTab("all")}
                  style={styles.switchTabCta}
                >
                  <Text style={styles.switchTabCtaText}>
                    {t("viewAllCount", { count: sortedAllAlerts.length })} ›
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          }
          renderItem={({ item }) => {
            const latestArt = item.articles?.[0];
            const publishDisplay = formatNewsTimestamp(
              latestArt?.published || item.last_updated,
              latestArt?.ingested_at
            );
            const isOnRoute = routeAlertIds.has(item.cluster_id);
            return (
              <TouchableOpacity
                style={[styles.alertCard, { borderLeftColor: item.color }]}
                onPress={() => {
                  setFocusCoords({
                    lat: item.lat,
                    lon: item.lon,
                    zoom: 14,
                    nonce: Date.now(),
                  });
                  setSelectedArea(item.area);
                }}
              >
                <View style={styles.alertTop}>
                  <View style={styles.alertTitleRow}>
                    <Ionicons name="location" size={14} color={item.color} />
                    <Text style={styles.alertArea}>{item.area}</Text>
                    <View
                      style={[
                        styles.eventTag,
                        { backgroundColor: `${item.color}18` },
                      ]}
                    >
                      <Text style={[styles.eventTagText, { color: item.color }]}>
                        {tEvent(item.event_type)}
                      </Text>
                    </View>
                  </View>
                  {typeof item.distance_to_route_km === "number" ? (
                    <Text style={styles.alertDist}>
                      {item.distance_to_route_km} km
                    </Text>
                  ) : isOnRoute ? (
                    <Text style={styles.onRoutePill}>{t("onRouteBadge")}</Text>
                  ) : (
                    <Text style={styles.alertCityLabel}>{item.city}</Text>
                  )}
                </View>
                {item.affected_road ? (
                  <Text style={styles.avoidRoadText}>
                    {t("avoidRoad")}: {item.affected_road}
                  </Text>
                ) : null}
                <Text style={styles.alertHeadline} numberOfLines={2}>
                  {item.sample_headline}
                </Text>
                <View style={styles.alertTimeRow}>
                  <Ionicons name="time-outline" size={12} color="#1A73E8" />
                  <Text style={styles.alertTimeText}>{publishDisplay}</Text>
                </View>
                <VeracityMeter
                  veracityPercent={item.veracity_percent}
                  credibilityScore={item.credibility_score}
                  veracityStatus={item.veracity_status}
                  veracitySummary={item.veracity_summary}
                  sources={item.sources}
                  compact
                />
              </TouchableOpacity>
            );
          }}
        />
      </DraggableBottomDrawer>

      <AreaDetailModal
        visible={Boolean(selectedArea)}
        areaName={selectedArea}
        alerts={selectedAreaAlerts}
        onClose={() => setSelectedArea(null)}
      />

      <HelpMenuModal
        visible={helpMenuOpen}
        onClose={() => setHelpOpen(false)}
        onRefreshAfterPermissions={() => {
          handleLocateMe(false);
          fetchAlerts(true);
        }}
      />
    </View>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <BigWarnAppContent />
    </I18nProvider>
  );
}

const styles = StyleSheet.create({
  scanIssuePill: { backgroundColor: "#FFFBEB", borderColor: "#FCD34D" },
  scanIssueText: { flex: 1, color: "#92400E", fontSize: 12, fontWeight: "700" },
  root: {
    flex: 1,
    backgroundColor: "#F8F9FA",
  },
  topOverlay: {
    position: "absolute",
    top: Platform.OS === "android" ? (RNStatusBar.currentHeight ?? 28) + 6 : 6,
    left: 12,
    right: 12,
    zIndex: 10,
  },
  topCard: {
    backgroundColor: "rgba(255, 255, 255, 0.96)",
    borderRadius: 20,
    padding: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    shadowColor: "#0F172A",
    shadowOpacity: 0.12,
    shadowRadius: 14,
    elevation: 8,
    gap: 8,
  },
  topCardCompact: {
    padding: 9,
    borderRadius: 16,
    gap: 6,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  menuBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  brandMark: { width: 20, height: 20 },
  brand: {
    color: "#0F172A",
    fontSize: 16.5,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 6 },
  langSwitchPill: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    gap: 3,
  },
  langSwitchOpt: {
    fontSize: 11,
    fontWeight: "700",
    color: "#64748B",
  },
  langSwitchOptActive: {
    color: "#1A73E8",
    fontWeight: "800",
  },
  langSep: {
    fontSize: 10,
    color: "#CBD5E1",
  },
  iconActionBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    alignItems: "center",
    justifyContent: "center",
  },
  placesBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  placesBtnActive: {
    backgroundColor: "#EFF6FF",
    borderColor: "#BFDBFE",
  },
  placesBtnText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#475569",
  },
  placesBtnTextActive: {
    color: "#1D4ED8",
  },
  crowdReportTopBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#F3E8FF",
    borderWidth: 1,
    borderColor: "#D8B4FE",
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  crowdReportTopText: { color: "#6D28D9", fontSize: 11, fontWeight: "800" },
  preNewsTag: {
    backgroundColor: "#F3E8FF",
    borderColor: "#C084FC",
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  preNewsTagText: {
    color: "#6D28D9",
    fontSize: 9,
    fontWeight: "900",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.48)",
    justifyContent: "flex-end",
  },
  crowdModalCard: {
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 18,
    gap: 10,
    borderTopWidth: 1,
    borderColor: "#E2E8F0",
  },
  crowdModalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  crowdModalKicker: {
    color: "#7C3AED",
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  crowdModalTitle: {
    color: "#0F172A",
    fontSize: 18,
    fontWeight: "800",
    marginTop: 2,
  },
  crowdModalDesc: {
    color: "#475569",
    fontSize: 12,
    lineHeight: 17,
  },
  crowdFieldLabel: {
    color: "#334155",
    fontSize: 11.5,
    fontWeight: "800",
    marginTop: 2,
  },
  crowdSizeRow: {
    flexDirection: "row",
    gap: 8,
  },
  crowdSizeBtn: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  crowdSizeBtnActive: {
    backgroundColor: "#F3E8FF",
    borderColor: "#8B5CF6",
  },
  crowdSizeText: {
    color: "#475569",
    fontSize: 12,
    fontWeight: "700",
  },
  crowdSizeTextActive: {
    color: "#6D28D9",
    fontWeight: "800",
  },
  crowdNoteInput: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 12.5,
    color: "#0F172A",
  },
  crowdSubmitBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    backgroundColor: "#7C3AED",
    paddingVertical: 12,
    borderRadius: 14,
    marginTop: 4,
  },
  crowdSubmitText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
  },
  collapseTopBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  todoRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  inputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingHorizontal: 11,
    gap: 7,
  },
  todoInput: {
    flex: 1,
    color: "#0F172A",
    paddingVertical: 8,
    fontSize: 13,
    fontWeight: "600",
  },
  clearInputBtn: {
    padding: 2,
  },
  pinBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
  },
  pinBtnActive: {
    backgroundColor: "#1A73E8",
    borderColor: "#185ABC",
  },
  pinBtnText: { color: "#DC2626", fontSize: 12, fontWeight: "800" },
  pinBtnTextActive: { color: "#FFFFFF" },
  unpinBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FFF1F2",
    borderWidth: 1,
    borderColor: "#FDA4AF",
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 14,
  },
  unpinBtnText: { color: "#BE123C", fontSize: 12, fontWeight: "800" },
  chipScroll: { flexDirection: "row" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#F1F5F9",
    borderWidth: 1,
    borderColor: "#E2E8F0",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    marginRight: 6,
  },
  chipText: { color: "#475569", fontSize: 11, fontWeight: "600" },
  cityChipActive: {
    backgroundColor: "#EFF6FF",
    borderColor: "#3B82F6",
  },
  cityChipTextActive: { color: "#1D4ED8", fontWeight: "800" },
  destChipActive: {
    backgroundColor: "#DCFCE7",
    borderColor: "#22C55E",
  },
  destChipTextActive: { color: "#15803D", fontWeight: "800" },
  advisoryPill: {
    marginTop: 6,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
    shadowColor: "#0F172A",
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 4,
  },
  advisorySingleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  advisoryTitle: { fontSize: 11, fontWeight: "800", letterSpacing: 0.2 },
  advisorySep: { color: "#94A3B8", fontSize: 11 },
  advisoryBodyCompact: {
    flex: 1,
    color: "#1E293B",
    fontSize: 11.5,
    fontWeight: "600",
  },
  pinBanner: {
    marginTop: 6,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#1A73E8",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    shadowColor: "#0F172A",
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 5,
  },
  pinBannerText: {
    flex: 1,
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "700",
  },
  pinBannerCancel: {
    backgroundColor: "rgba(255, 255, 255, 0.22)",
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pinBannerCancelText: {
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "800",
  },
  mapActionStack: {
    position: "absolute",
    right: 12,
    bottom: Platform.OS === "ios" ? 96 : 86,
    alignItems: "flex-end",
    gap: 8,
    zIndex: 15,
  },
  mapActionStackHalf: {
    bottom: "48%",
  },
  mapActionStackHidden: {
    opacity: 0,
    pointerEvents: "none",
  },
  locateBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    shadowColor: "#0F172A",
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 6,
  },
  mapPillBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: "rgba(255, 255, 255, 0.96)",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    shadowColor: "#0F172A",
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 4,
  },
  mapPillText: { color: "#1E293B", fontSize: 11, fontWeight: "700" },
  bottomSheet: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: "#FFFFFF",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: "#CBD5E1",
    paddingHorizontal: 14,
    shadowColor: "#0F172A",
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 18,
    zIndex: 20,
  },
  sheetHandleArea: {
    paddingTop: 9,
    paddingBottom: 8,
  },
  handleBar: {
    width: 44,
    height: 5,
    borderRadius: 999,
    backgroundColor: "#CBD5E1",
    alignSelf: "center",
    marginBottom: 8,
  },
  sheetHeaderRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  sheetTitleCol: {
    flex: 1,
  },
  sheetTitleBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  feedTitle: {
    color: "#0F172A",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  totalMapBadge: {
    backgroundColor: "#EFF6FF",
    borderColor: "#BFDBFE",
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1.5,
  },
  totalMapBadgeText: {
    color: "#1D4ED8",
    fontSize: 10,
    fontWeight: "700",
  },
  dragInstructionText: {
    color: "#64748B",
    fontSize: 10.5,
    fontWeight: "500",
    marginTop: 2,
  },
  sheetRightRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  drawerActionBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  drawerOffBtn: {
    backgroundColor: "#FEF2F2",
  },
  drawerTabsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
    marginBottom: 8,
  },
  segmentedTabs: {
    flexDirection: "row",
    backgroundColor: "#F1F5F9",
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  drawerTabBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  drawerTabBtnActive: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#0F172A",
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  drawerTabText: {
    color: "#64748B",
    fontSize: 11,
    fontWeight: "700",
  },
  drawerTabTextActive: {
    color: "#0F172A",
    fontWeight: "800",
  },
  suppressedLabel: { color: "#64748B", fontSize: 10.5, fontWeight: "600" },
  emptyFeedBox: {
    alignItems: "center",
    paddingVertical: 24,
    paddingHorizontal: 16,
  },
  emptyFeedTitle: {
    color: "#0F172A",
    fontSize: 14,
    fontWeight: "800",
    marginTop: 6,
  },
  emptyFeed: {
    color: "#64748B",
    fontSize: 12.5,
    textAlign: "center",
    marginTop: 4,
    lineHeight: 18,
  },
  switchTabCta: {
    marginTop: 12,
    backgroundColor: "#EFF6FF",
    borderWidth: 1,
    borderColor: "#BFDBFE",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  switchTabCtaText: {
    color: "#1D4ED8",
    fontSize: 12,
    fontWeight: "700",
  },
  alertCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 14,
    padding: 12,
    marginBottom: 9,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    borderLeftWidth: 4,
    shadowColor: "#0F172A",
    shadowOpacity: 0.04,
    shadowRadius: 5,
    elevation: 1,
  },
  alertTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 4,
  },
  alertTitleRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  alertArea: { color: "#0F172A", fontSize: 14, fontWeight: "800" },
  eventTag: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  eventTagText: { fontSize: 10, fontWeight: "800" },
  alertDist: { color: "#475569", fontSize: 11, fontWeight: "700" },
  onRoutePill: {
    color: "#DC2626",
    backgroundColor: "#FEE2E2",
    fontSize: 9.5,
    fontWeight: "800",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  alertCityLabel: {
    color: "#64748B",
    fontSize: 11,
    fontWeight: "600",
  },
  avoidRoadText: {
    color: "#DC2626",
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 3,
  },
  alertHeadline: { color: "#1E293B", fontSize: 12.5, lineHeight: 17.5, fontWeight: "600" },
  alertTimeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 5,
    marginBottom: 2,
  },
  alertTimeText: {
    color: "#1A73E8",
    fontSize: 10.5,
    fontWeight: "600",
  },
});
