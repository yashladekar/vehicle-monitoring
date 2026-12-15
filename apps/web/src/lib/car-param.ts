import { getHeroVehicle } from "@vehicle-monitoring/voc-core";

/** `?car=VOC-1234` keeps the Driver Companion on one car across reloads and shared links. */
const KEY = "car";

/** The car named in the URL, if it is one the companion can show. */
export function readCarParam(): string | null {
  if (typeof window === "undefined") return null;
  const id = new URLSearchParams(window.location.search).get(KEY)?.trim().toUpperCase();
  return id && getHeroVehicle(id) ? id : null;
}

/** Replaces, rather than pushes, so switching cars does not fill the back button. */
export function writeCarParam(id: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (id) url.searchParams.set(KEY, id);
  else url.searchParams.delete(KEY);
  if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
}
