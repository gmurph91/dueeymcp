/** Compact replies for card writes. */

/** Write replies echo a stored value only if its JSON is at most this long; bigger fields are named only. */
const MAX_ECHO_CHARS = 120;

export type Json = Record<string, unknown>;

type ChecklistItem = { text?: unknown; completed?: unknown };

const DATE_FIELDS = new Set(["dueDate", "startDate", "deletedAt", "completedAt"]);
/** Fields the API re-cases before storing. */
const CASELESS_FIELDS = new Set(["priority", "effortEstimate"]);

const text = (v: unknown) => String(v ?? "").trim();
const isEmpty = (v: unknown) => v === null || v === undefined || v === "";
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

/**
 * Whether the stored card reflects what was sent. The API silently ignores or drops values it
 * doesn't accept, so this allows only for its own normalization (trimming, casing, deduplication).
 */
function isStored(key: string, sent: unknown, card: Json): boolean {
  const stored = card[key];
  if (key === "agentSession") {
    const { sessionId, status } = (sent ?? {}) as Json;
    const history = (card.agentSessions ?? []) as Json[];
    return history.some((e) => e.sessionId === text(sessionId) && e.status === status);
  }
  if (sent === null) return isEmpty(stored);
  if (key === "position" && (sent === "top" || sent === "bottom")) return typeof stored === "number";
  // Member references (e.g. emails) may be rewritten on save, so compare how many were kept.
  if (key === "members") {
    if (!Array.isArray(sent)) return false;
    const expected = unique(sent.map((m) => text(m).toLowerCase()));
    return Array.isArray(stored) && stored.length === expected.length;
  }
  if (key === "assignee") return typeof sent === "string" && (text(sent) === "") === isEmpty(stored);
  if (key === "labels") {
    if (!Array.isArray(sent) || !Array.isArray(stored)) return false;
    const expected = unique(sent.map((l) => (typeof l === "string" ? l.trim().toLowerCase() : "")));
    const kept = stored.every((l) => expected.includes(String(l).toLowerCase()));
    // Rejected labels are explained in `labelWarnings`.
    return kept && (stored.length === expected.length || card.labelWarnings !== undefined);
  }
  if (key === "checklist") {
    if (!Array.isArray(sent) || !Array.isArray(stored) || sent.length !== stored.length) return false;
    return sent.every((raw, i) => {
      const item = (typeof raw === "string" ? { text: raw } : (raw ?? {})) as ChecklistItem;
      const saved = stored[i] as ChecklistItem;
      return text(item.text) === saved.text && Boolean(item.completed) === Boolean(saved.completed);
    });
  }
  if (Array.isArray(sent)) {
    return Array.isArray(stored) && JSON.stringify(sent.map(text)) === JSON.stringify(stored);
  }
  if (typeof sent === "string") {
    if (text(sent) === "") return isEmpty(stored);
    if (typeof stored !== "string") return false;
    if (DATE_FIELDS.has(key)) return stored === sent || Date.parse(stored) === Date.parse(sent);
    return CASELESS_FIELDS.has(key) ? stored.toLowerCase() === text(sent).toLowerCase() : stored.trim() === text(sent);
  }
  return JSON.stringify(sent) === JSON.stringify(stored);
}

/** Compact reply for a card write. `sent` is the fields the caller asked to set; values come from the stored card. */
export function confirmCard(card: Json, sent: Json, extra: Json = {}) {
  const changed: string[] = [];
  const unconfirmed: string[] = [];
  const values: Json = {};
  for (const [key, requested] of Object.entries(sent)) {
    if (requested === undefined) continue;
    const applied = isStored(key, requested, card);
    (applied ? changed : unconfirmed).push(key);
    // agentSession upserts into the session history; the card has no field of that name.
    if (key === "agentSession") {
      if (!("agentSessionId" in sent)) values.agentSessionId = card.agentSessionId ?? null;
      continue;
    }
    const stored = card[key] ?? null;
    // title and listId are already top-level; checklists are summarized as checklistProgress.
    if (["title", "listId", "checklist"].includes(key) || (!applied && stored === null)) continue;
    if (JSON.stringify(stored).length <= MAX_ECHO_CHARS) values[key] = stored;
  }
  const checklist = (card.checklist ?? []) as ChecklistItem[];
  const warnings = Object.fromEntries(
    ["labelsCreated", "labelWarnings"].filter((k) => card[k] !== undefined).map((k) => [k, card[k]])
  );
  return {
    id: card.id,
    cardKey: card.cardKey,
    title: card.title,
    listId: card.listId,
    changed,
    ...(Object.keys(values).length > 0 ? { values } : {}),
    ...(unconfirmed.length > 0 ? { unconfirmed } : {}),
    ...(sent.checklist !== undefined
      ? { checklistProgress: `${checklist.filter((c) => c.completed).length}/${checklist.length}` }
      : {}),
    ...extra,
    ...warnings,
  };
}
