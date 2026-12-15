import type { Route } from "next";

const INVITE_KEY = "voc-invite";

/**
 * An invitation's token sits behind the `#` of its link, so it never reaches a server log. It is
 * kept for this tab while the person signs in.
 */
export function takeInviteFromLink(): string | null {
  const token = window.location.hash.slice(1);
  try {
    if (token) sessionStorage.setItem(INVITE_KEY, token);
    return token || sessionStorage.getItem(INVITE_KEY);
  } catch {
    return token || null;
  }
}

export function forgetInvite() {
  try {
    sessionStorage.removeItem(INVITE_KEY);
  } catch {
    // Nothing was stored.
  }
}

/** Back to what the person was doing. Only known pages, so a link cannot send them elsewhere. */
export function afterSignIn(): Route {
  try {
    if (sessionStorage.getItem(INVITE_KEY)) return "/join";
  } catch {
    // Without storage there is no invitation waiting.
  }
  return new URLSearchParams(window.location.search).get("next") === "map" ? "/" : "/dashboard";
}
