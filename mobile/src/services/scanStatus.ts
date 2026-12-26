/** Why this phone is not contributing a complete crowd scan. Null means everything is working. */
export type ScanIssue =
  | "locationPermission"
  | "locationOff"
  | "noFix"
  | "sendFailed"
  | "nearbyPermission"
  | "bluetoothOff";

export interface ScanState {
  locationGranted: boolean;
  locationOn: boolean;
  hasFix: boolean;
  sendFailures: number;
  hasBlePerm: boolean;
  bluetoothOn: boolean;
}

/** The first three stop scans completely, so they come before the Bluetooth problems. */
export function findScanIssue(s: ScanState): ScanIssue | null {
  if (!s.locationGranted) return "locationPermission";
  if (!s.locationOn) return "locationOff";
  if (!s.hasFix) return "noFix";
  if (s.sendFailures >= 3) return "sendFailed";
  if (!s.hasBlePerm) return "nearbyPermission";
  if (!s.bluetoothOn) return "bluetoothOff";
  return null;
}

/** Runs one task at a time: callers that arrive while it runs share the same result. */
export function shareInFlight<T>(task: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () => {
    if (!running) {
      running = task().finally(() => {
        running = null;
      });
    }
    return running;
  };
}
