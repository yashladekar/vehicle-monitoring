const KEY = "voc-demo-session";
const keyFor = (placeId: string | undefined) => (placeId ? `${KEY}:${placeId}` : KEY);

/** Each place keeps its own history, so faults saved in one city never appear in another. */
export function loadDemoSession(placeId: string | undefined) {
  const key = keyFor(placeId);
  try {
    const stored = localStorage.getItem(key);
    if (stored) return stored;
    const id = crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    // Storage can be blocked; the demo then simply forgets its history on reload.
    return crypto.randomUUID();
  }
}

/** After the demo became a workspace, the next one here starts empty. */
export function forgetDemoSession(placeId: string | undefined) {
  try {
    localStorage.removeItem(keyFor(placeId));
  } catch {
    // Nothing was stored.
  }
}
