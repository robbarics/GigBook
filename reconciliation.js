export const RECORD_IDS = ["A", "B", "C"];
export const MAX_TEST_RECEIPT_BYTES = 256 * 1024;
const MAX_REVISIONS = 40;
const TEST_REMINDER_AGE = 60_000;
const ROLES = ["office", "roadie"];

function initialRevision(record) {
  return { record, id: `start-${record}`, base: null, text: `Synthetic record ${record}`,
    deleted: false, receipt: null, changedAt: 0 };
}

export function startReconciliation(role) {
  if (!ROLES.includes(role)) throw new Error("Choose a test device.");
  const archive = Object.fromEntries(
    RECORD_IDS.map((record) => [record, [initialRevision(record)]]),
  );
  return { role, archive, pending: [], conflicts: [], reviewed: [], declined: [], received: {} };
}

export function archiveHead(state, record) {
  return state.archive[record].at(-1);
}

export function currentRecord(state, record) {
  return state.pending.findLast((revision) => revision.record === record) ?? archiveHead(state, record);
}

export function editRecord(state, record, expectedId, { text, deleted, receipt }, now = Date.now()) {
  const current = currentRecord(state, record);
  if (current.id !== expectedId || current.deleted) throw new Error("Record changed. Reload before editing.");
  const revision = validateRevision({
    record, id: `${state.role}-${crypto.randomUUID()}`, base: current.id,
    text: deleted ? "" : text, deleted, receipt: deleted ? null : receipt ?? current.receipt,
    changedAt: now,
  }, state.role);
  if (revision.text === current.text && revision.deleted === current.deleted &&
      same(revision.receipt, current.receipt)) return;
  if (state.role === "office") appendRevision(state.archive[record], revision);
  else appendRevision(state.pending, revision);
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function source(id) {
  if (typeof id !== "string") return undefined;
  return /^(office|roadie)-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.exec(id)?.[1];
}

function validateRevision(data, role) {
  if (!data || !RECORD_IDS.includes(data.record)) throw new Error("Unknown test record.");
  const { record, id, base, text, deleted, changedAt } = data;
  if (source(id) !== role || !role || id === base ||
      (base !== initialRevision(record).id && !source(base)) ||
      typeof text !== "string" || text.length > 1000 || typeof deleted !== "boolean" ||
      !Number.isSafeInteger(changedAt) || changedAt <= 0 ||
      (deleted && (text !== "" || data.receipt !== null))) {
    throw new Error("Invalid record revision.");
  }
  let receipt = null;
  if (data.receipt !== null) {
    const { name, type, base64 } = data.receipt ?? {};
    if (record !== "A" || typeof name !== "string" || !name || name.length > 255 ||
        !["image/jpeg", "image/png"].includes(type) || typeof base64 !== "string" ||
        base64.length > 4 * Math.ceil(MAX_TEST_RECEIPT_BYTES / 3)) {
      throw new Error("Invalid mock receipt.");
    }
    const bytes = atob(base64);
    if (!bytes.length || bytes.length > MAX_TEST_RECEIPT_BYTES || btoa(bytes) !== base64) {
      throw new Error("Invalid mock receipt bytes.");
    }
    receipt = { name, type, base64 };
  }
  return { record, id, base, text, deleted, receipt, changedAt };
}

function appendRevision(list, revision) {
  if (list.length >= MAX_REVISIONS) throw new Error("This synthetic test has reached its revision limit.");
  list.push(revision);
}

function validateList(list) {
  if (!Array.isArray(list) || list.length > MAX_REVISIONS) throw new Error("Invalid revision list.");
  return list;
}

function validateUnique(revisions) {
  if (new Set(revisions.map(({ id }) => id)).size !== revisions.length) {
    throw new Error("Repeated revision in test file.");
  }
}

function adoptedRevisions(archive) {
  return RECORD_IDS.flatMap((record) => archive[record]
    .filter(({ id }) => source(id) === "roadie")
    .map(({ id }) => id));
}

export function makeExchange(state) {
  if (state.role === "roadie") {
    const received = Object.fromEntries(RECORD_IDS.map((record) => [record, archiveHead(state, record).id]));
    return { kind: "changes", revisions: state.pending, received };
  }
  return {
    kind: "return", archive: state.archive, adopted: adoptedRevisions(state.archive),
    declined: state.reviewed.map(({ id }) => id),
  };
}

export function parseExchange(data) {
  if (data?.kind === "changes") {
    const revisions = validateList(data.revisions).map((revision) => validateRevision(revision, "roadie"));
    validateUnique(revisions);
    const received = Object.fromEntries(RECORD_IDS.map((record) => {
      const id = data.received?.[record];
      if (id !== initialRevision(record).id && !source(id)) throw new Error("Invalid receipt of Office archive.");
      return [record, id];
    }));
    return { kind: data.kind, revisions, received };
  }
  if (data?.kind !== "return") throw new Error("Unknown reconciliation file.");
  const archive = Object.fromEntries(RECORD_IDS.map((record) => {
    const [seed, ...revisions] = validateList(data.archive?.[record]);
    const initial = initialRevision(record);
    if (!same(seed, initial)) throw new Error("Unknown starting revision.");
    const history = revisions.map((entry) => {
      const revision = validateRevision(entry, source(entry?.id));
      if (revision.record !== record) throw new Error("Revision attached to the wrong record.");
      return revision;
    });
    return [record, [initial, ...history]];
  }));
  validateUnique(Object.values(archive).flat());
  const adopted = adoptedRevisions(archive);
  if (!same(data.adopted, adopted)) throw new Error("Acknowledgments must match adopted Office revisions.");
  const declined = validateList(data.declined);
  if (new Set(declined).size !== declined.length ||
      declined.some((id) => source(id) !== "roadie" || adopted.includes(id))) {
    throw new Error("Invalid Office conflict decisions.");
  }
  return { kind: data.kind, archive, adopted, declined };
}

function importChanges(state, { revisions, received }) {
  for (const record of RECORD_IDS) {
    const history = state.archive[record];
    const position = history.findIndex(({ id }) => id === received[record]);
    if (position === -1) throw new Error("The Office has no matching archive revision.");
    const previous = history.findIndex(({ id }) => id === state.received[record]);
    if (position > previous) state.received[record] = received[record];
  }

  let adopted = 0;
  let conflicts = 0;
  for (const revision of revisions) {
    const { record, id, base, deleted } = revision;
    const current = archiveHead(state, record);
    const known = Object.values(state.archive).flat().concat(state.conflicts, state.reviewed)
      .find((entry) => entry.id === id);
    if (known) {
      if (!same(known, revision)) throw new Error("Previously seen revision has different content.");
      continue;
    }
    if (base === current.id && (!current.deleted || deleted)) {
      appendRevision(state.archive[record], revision);
      adopted++;
    } else {
      appendRevision(state.conflicts, revision);
      conflicts++;
    }
  }
  return `Adopted ${adopted}. New conflicts ${conflicts}.`;
}

function importReturn(state, { archive, adopted, declined }) {
  const acknowledged = new Set(adopted);
  for (const record of RECORD_IDS) {
    const local = state.archive[record];
    const incoming = archive[record];
    const commonLength = Math.min(local.length, incoming.length);
    if (!same(local.slice(0, commonLength), incoming.slice(0, commonLength))) {
      throw new Error("Conflicting Office archive history.");
    }
    if (incoming.length > local.length) state.archive[record] = incoming;
  }
  state.declined = [...new Set([...state.declined, ...declined])];
  const before = state.pending.length;
  state.pending = state.pending.filter((revision) => {
    if (!acknowledged.has(revision.id)) return true;
    const accepted = archive[revision.record].find(({ id }) => id === revision.id);
    if (!same(revision, accepted)) throw new Error("Acknowledgment does not match the pending revision.");
    return false;
  });
  return `Confirmed ${before - state.pending.length} adopted revisions. ${state.pending.length} pending.`;
}

export function applyExchange(state, exchange) {
  if (state.role === "office" && exchange.kind === "changes") return importChanges(state, exchange);
  if (state.role === "roadie" && exchange.kind === "return") return importReturn(state, exchange);
  throw new Error("This file belongs on the other test device.");
}

export function resolveConflict(state, incomingId, expectedHead, keep) {
  const index = state.conflicts.findIndex(({ id }) => id === incomingId);
  if (state.role !== "office" || index < 0 || !ROLES.includes(keep)) throw new Error("Unknown conflict.");
  const incoming = state.conflicts[index];
  if (archiveHead(state, incoming.record).id !== expectedHead) {
    throw new Error("The Office version changed. Review both sides again.");
  }
  state.conflicts.splice(index, 1);
  if (keep === "roadie") appendRevision(state.archive[incoming.record], incoming);
  else appendRevision(state.reviewed, incoming);
}

export function pendingRevisions(state) {
  if (state.role === "roadie") return state.pending;
  return RECORD_IDS.flatMap((record) => {
    const history = state.archive[record];
    const lastReceived = history.findIndex(({ id }) => id === state.received[record]);
    return history.slice(lastReceived + 1).filter(({ id }) => source(id) === "office");
  });
}

export function reminder(state, now = Date.now()) {
  const changes = pendingRevisions(state);
  if (!changes.length) return "No outstanding changes.";
  const overdue = changes.some(({ changedAt }) => now - changedAt >= TEST_REMINDER_AGE);
  return `${changes.length} outstanding revision(s). ${overdue ? "Test reminder overdue." : "Ready to exchange."}`;
}
