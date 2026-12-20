import {
  AlertTriangle,
  Ban,
  CarFront,
  Construction,
  Crosshair,
  Flame,
  Megaphone,
  ShieldAlert,
  Swords,
  Waves,
  ZapOff,
  type LucideIcon,
} from "lucide-react";

export interface EventMeta {
  label: string;
  icon: LucideIcon;
}

/** Formal display names + icons for every taxonomy event type (backend + frontend). */
export const EVENT_META: Record<string, EventMeta> = {
  gunfire: { label: "Gunfire / explosion", icon: Crosshair },
  murder: { label: "Violent crime", icon: ShieldAlert },
  fire: { label: "Fire / arson", icon: Flame },
  clash: { label: "Clash / violence", icon: Swords },
  blockade: { label: "Road blockade", icon: Construction },
  strike: { label: "Strike / hartal", icon: Ban },
  procession: { label: "Procession / protest", icon: Megaphone },
  accident: { label: "Road accident", icon: CarFront },
  waterlogging: { label: "Waterlogging / flood", icon: Waves },
  power_outage: { label: "Power / gas outage", icon: ZapOff },
};

export function eventMeta(key: string): EventMeta {
  return (
    EVENT_META[key] || {
      label: key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      icon: AlertTriangle,
    }
  );
}

export function EventIcon({ type, className }: { type: string; className?: string }) {
  const Icon = eventMeta(type).icon;
  return <Icon className={className} aria-hidden />;
}
