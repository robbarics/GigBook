import {
  MAX_TEST_RECEIPT_BYTES, applyExchange, archiveHead, currentRecord, editRecord,
  makeExchange, parseExchange, reminder, resolveConflict, startReconciliation,
} from "./reconciliation.js";

const offlineStatus = document.querySelector("#offline-status");
const recordStatus = document.querySelector("#record-status");
const attachmentStatus = document.querySelector("#attachment-status");
const form = document.querySelector("#record-form");
const fields = document.querySelector("#record-fields");
const recordText = document.querySelector("#record-text");
const receiptInput = document.querySelector("#receipt");
const preview = document.querySelector("#preview");
const exchangeFields = document.querySelector("#exchange-fields");
const preparePackage = document.querySelector("#prepare-package");
const sharePackage = document.querySelector("#share-package");
const downloadPackage = document.querySelector("#download-package");
const importPackage = document.querySelector("#import-package");
const exchangeStatus = document.querySelector("#exchange-status");
const MAX_RECEIPT_BYTES = 12 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 17 * 1024 * 1024;
const RECEIPT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
let preparedFile;
let database;
let receipt;
let previewUrl;

async function enableOfflineShell() {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    offlineStatus.textContent = "Offline shell unavailable. Open the trusted HTTPS URL.";
    return;
  }
  const workerUrl = new URL("./sw.js", window.location.href).href;
  const showReady = () => {
    if (navigator.serviceWorker.controller?.scriptURL === workerUrl) {
      offlineStatus.textContent = "Offline shell ready";
    }
  };
  navigator.serviceWorker.addEventListener("controllerchange", showReady);
  showReady();
  try {
    const registration = await navigator.serviceWorker.register(workerUrl, { scope: "./" });
    const installing = registration.installing;
    installing?.addEventListener("statechange", () => {
      if (installing.state === "redundant" && navigator.serviceWorker.controller?.scriptURL !== workerUrl) {
        offlineStatus.textContent = "Offline setup failed. Reload the test page while online.";
      }
    });
    showReady();
  } catch {
    offlineStatus.textContent = "Offline setup failed. Reload the test page while online.";
  }
}

function showReceipt() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const blob = receipt && (receipt.blob ?? new Blob([receipt.bytes], { type: receipt.type }));
  previewUrl = blob ? URL.createObjectURL(blob) : undefined;
  preview.hidden = !previewUrl;
  attachmentStatus.textContent = receipt ? receipt.name : "No receipt attached.";
  if (previewUrl) {
    preview.src = previewUrl;
  } else {
    preview.removeAttribute("src");
  }
}

function openRecord() {
  const request = indexedDB.open("gigbook-pages-probe", 1);
  request.onupgradeneeded = () => request.result.createObjectStore("records");
  request.onerror = () => {
    recordStatus.textContent = "Could not open the local test database.";
    document.querySelector("#reconciliation-status").textContent = recordStatus.textContent;
  };
  request.onsuccess = () => {
    database = request.result;
    openReconciliation();
    const read = database.transaction("records").objectStore("records").get("test");
    read.onerror = () => {
      recordStatus.textContent = "Could not read the saved record.";
    };
    read.onsuccess = () => {
      recordText.value = read.result?.text ?? "";
      receipt = read.result?.receipt;
      showReceipt();
      fields.disabled = false;
      exchangeFields.disabled = false;
      exchangeStatus.textContent = "Receipt byte storage ready.";
      recordStatus.textContent = read.result ? "Saved record loaded." : "Ready to save a record.";
    };
  };
}

preview.addEventListener("error", () => {
  attachmentStatus.textContent = "Receipt selected. This image could not be previewed.";
});

receiptInput.addEventListener("change", async () => {
  const file = receiptInput.files[0];
  if (!file) return;
  setBusy(true);
  try {
    const bytes = await file.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength !== file.size) throw new Error("Incomplete receipt read.");
    receipt = { name: file.name, type: file.type, bytes };
    showReceipt();
    recordStatus.textContent = "Receipt selected. Save the record to keep it.";
  } catch {
    recordStatus.textContent = "Could not read the selected receipt file.";
  } finally {
    receiptInput.value = "";
    setBusy(false);
  }
});

function setBusy(busy) {
  fields.disabled = busy;
  exchangeFields.disabled = busy;
}

function readSavedRecord() {
  return new Promise((resolve, reject) => {
    const request = database.transaction("records").objectStore("records").get("test");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function saveRecord(record) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("records", "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore("records").put(record, "test");
  });
}

function resetPreparedFile() {
  if (!preparedFile) return;
  URL.revokeObjectURL(downloadPackage.href);
  downloadPackage.removeAttribute("href");
  downloadPackage.hidden = true;
  sharePackage.hidden = true;
  preparedFile = undefined;
  exchangeStatus.textContent = "";
}

async function readLegacyReceipt(attachment) {
  const { name, blob } = attachment;
  try {
    const bytes = await blob.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength !== blob.size) throw new Error("Incomplete receipt read.");
    return { name, type: blob.type, bytes };
  } catch {
    throw new Error("Could not read the legacy receipt bytes. The saved attachment was kept.");
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(true);
  try {
    const savedReceipt = receipt?.blob ? await readLegacyReceipt(receipt) : receipt;
    await saveRecord({ text: recordText.value, receipt: savedReceipt });
    if (receipt !== savedReceipt) {
      receipt = savedReceipt;
      showReceipt();
    }
    resetPreparedFile();
    recordStatus.textContent = "Record saved on this device.";
  } catch (error) {
    recordStatus.textContent = `Save failed. The previous record is still stored. ${error?.message ?? ""}`;
  } finally {
    setBusy(false);
  }
});

function receiptBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  // Use a multiple of three so only the final Base64 chunk can have padding.
  const chunkSize = 24 * 1024;
  const encoded = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    encoded.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return encoded.join("");
}

async function packageDigest(text, { name, type, base64 }) {
  return sha256Text(JSON.stringify([text, name, type, base64]));
}

async function sha256Text(value) {
  const data = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validateFields(text, name, type) {
  if (typeof text !== "string" || text.length > 1000 ||
      typeof name !== "string" || !name || name.length > 255 ||
      !RECEIPT_TYPES.has(type)) {
    throw new Error("Unsupported record text or receipt format.");
  }
}

preparePackage.addEventListener("click", async () => {
  setBusy(true);
  resetPreparedFile();
  let step = "read saved record from IndexedDB";
  try {
    const saved = await readSavedRecord();
    step = "check saved receipt metadata";
    let attachment = saved?.receipt;
    const size = attachment?.bytes?.byteLength ?? attachment?.blob?.size;
    if (!size) throw new Error("Save a test record with a mock receipt first.");
    if (size > MAX_RECEIPT_BYTES) throw new Error("Use a receipt file of 12 MiB or less.");

    const { text } = saved;
    if (attachment.blob) {
      step = "read legacy receipt bytes";
      attachment = await readLegacyReceipt(attachment);
    }
    const { name, type, bytes } = attachment;
    step = "encode receipt bytes";
    validateFields(text, name, type);
    const encodedReceipt = { name, type, base64: receiptBase64(bytes) };
    step = "compute SHA-256 checksum";
    const sha256 = await packageDigest(text, encodedReceipt);
    step = "serialize test package";
    const json = JSON.stringify({ format: "gigbook-test-exchange", version: 1, text, receipt: encodedReceipt, sha256 });
    step = "construct export File";
    preparedFile = new File([json], downloadPackage.download, { type: "text/plain" });
    step = "create download URL";
    downloadPackage.href = URL.createObjectURL(preparedFile);
    downloadPackage.hidden = false;
    step = "check system file sharing";
    sharePackage.hidden = !(navigator.share && navigator.canShare?.({ files: [preparedFile] }));
    const availability = sharePackage.hidden ? "Direct share unavailable. Download the file." : "Share or download the file.";
    exchangeStatus.textContent = `${availability} SHA-256: ${sha256}`;
  } catch (error) {
    const detail = error?.message ? `${error.name}: ${error.message}` : "Unknown error";
    exchangeStatus.textContent = `Export failed (${step}). ${detail}`;
  } finally {
    setBusy(false);
  }
});

sharePackage.addEventListener("click", async () => {
  try {
    await navigator.share({ files: [preparedFile] });
  } catch (error) {
    if (error.name !== "AbortError") {
      exchangeStatus.textContent += " Direct share failed. Use Download file.";
    }
  }
});

async function readPackage(file) {
  if (file.size > MAX_PACKAGE_BYTES) throw new Error("Test file is too large.");
  const data = JSON.parse(await file.text());
  if (data?.format !== "gigbook-test-exchange" || data.version !== 1 || !data.receipt) {
    throw new Error("Unsupported GigBook test file.");
  }
  const { text, sha256 } = data;
  const { name, type, base64 } = data.receipt;
  validateFields(text, name, type);
  if (typeof base64 !== "string" || base64.length > 4 * Math.ceil(MAX_RECEIPT_BYTES / 3)) {
    throw new Error("Invalid or oversized receipt data.");
  }
  const raw = atob(base64);
  if (!raw.length || raw.length > MAX_RECEIPT_BYTES || btoa(raw) !== base64 ||
      await packageDigest(text, { name, type, base64 }) !== sha256) {
    throw new Error("Receipt data or package checksum is invalid.");
  }
  const bytes = await decodeReceipt(raw, type);
  return { record: { text, receipt: { name, type, bytes } }, sha256 };
}

async function decodeReceipt(raw, type) {
  const bytes = Uint8Array.from(raw, (character) => character.charCodeAt(0)).buffer;
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
  } catch {
    throw new Error("This device could not decode the mock receipt.");
  } finally {
    URL.revokeObjectURL(url);
  }
  return bytes;
}

importPackage.addEventListener("change", async () => {
  const file = importPackage.files[0];
  if (!file) return;
  importPackage.value = "";
  setBusy(true);
  try {
    const { record, sha256 } = await readPackage(file);
    if (!window.confirm("Replace the local test record and any unsaved edits with the received test record?")) {
      exchangeStatus.textContent = "Import canceled.";
      return;
    }
    await saveRecord(record);
    resetPreparedFile();
    recordText.value = record.text;
    receipt = record.receipt;
    receiptInput.value = "";
    showReceipt();
    recordStatus.textContent = "Imported record saved on this device.";
    exchangeStatus.textContent = `Package verified and imported. SHA-256: ${sha256}`;
  } catch (error) {
    exchangeStatus.textContent = `Import failed. Local record kept. ${error?.message ?? ""}`;
  } finally {
    setBusy(false);
  }
});

function openReconciliation() {
  const chooseRole = document.querySelector("#choose-test-role");
  const roleInput = document.querySelector("#test-role");
  const controls = document.querySelector("#reconciliation-controls");
  const status = document.querySelector("#reconciliation-status");
  const edit = document.querySelector("#reconciliation-edit");
  const record = document.querySelector("#test-record");
  const text = document.querySelector("#test-text");
  const receiptInput = document.querySelector("#test-receipt");
  const picture = document.querySelector("#test-receipt-preview");
  const discard = document.querySelector("#discard-test-edit");
  const conflicts = document.querySelector("#test-conflicts");
  const prepare = document.querySelector("#prepare-reconciliation");
  const share = document.querySelector("#share-reconciliation");
  const download = document.querySelector("#download-reconciliation");
  const incoming = document.querySelector("#import-reconciliation");
  const key = "phase-2b";
  let state;
  let selected = record.value;
  let busy = false;
  let file;
  let pictureUrl;

  function dirty() {
    return text.value !== currentRecord(state, selected).text || receiptInput.files.length > 0;
  }

  function refreshReminder() {
    document.querySelector("#test-reminder").textContent = reminder(state);
  }

  function render() {
    chooseRole.hidden = Boolean(state);
    controls.hidden = !state;
    if (!state) return;
    refreshReminder();
    document.querySelector("#reconciliation-role").textContent =
      state.role === "office" ? "The Office" : "The Roadie";
    const current = currentRecord(state, selected);
    const canonical = archiveHead(state, selected);
    const pendingLabel = state.declined.includes(current.id) ? " · Office kept its version. Local revision retained." :
      current.id !== canonical.id ? " · Local revision pending" : "";
    const describe = (revision) => revision.deleted ? "Deleted" : revision.text;
    document.querySelector("#test-archive-head").textContent = `Office archive: ${describe(canonical)}${pendingLabel}`;
    text.value = current.text;
    receiptInput.value = "";
    text.disabled = current.deleted;
    document.querySelector("#save-test-edit").disabled = current.deleted;
    document.querySelector("#delete-test-record").disabled = current.deleted;
    receiptInput.hidden = selected !== "A" || current.deleted || Boolean(current.receipt);
    document.querySelector("#test-receipt-label").hidden = receiptInput.hidden;
    discard.hidden = true;
    document.querySelector("#test-receipt-name").textContent = current.receipt?.name ?? "";
    if (pictureUrl) URL.revokeObjectURL(pictureUrl);
    pictureUrl = undefined;
    picture.hidden = !current.receipt;
    if (current.receipt) {
      const { type, base64 } = current.receipt;
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      pictureUrl = URL.createObjectURL(new Blob([bytes], { type }));
      picture.src = pictureUrl;
    } else {
      picture.removeAttribute("src");
    }

    conflicts.replaceChildren();
    for (const revision of [...state.conflicts, ...state.reviewed]) {
      const head = archiveHead(state, revision.record);
      const details = document.createElement("p");
      const note = state.reviewed.includes(revision) ? "Office choice recorded" : `Office: ${describe(head)}`;
      details.textContent = `Record ${revision.record} · ${note} · Roadie: ${describe(revision)}` +
        (revision.receipt ? ` · Roadie receipt: ${revision.receipt.name}` : "");
      conflicts.append(details);
      if (state.reviewed.includes(revision)) continue;
      for (const [role, label] of [["office", "Keep Office version"], ["roadie", "Adopt Roadie version"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", () => run(async () => {
          requireSaved();
          return update((draft) => {
            resolveConflict(draft, revision.id, head.id, role);
            return role === "office" ? "Office version kept. Roadie revision retained for review." :
              "Roadie revision adopted. Prepare a return file to acknowledge it.";
          });
        }));
        conflicts.append(button);
      }
    }
  }

  function requireSaved() {
    if (dirty()) throw new Error("Save or discard the unsaved edit first.");
  }

  function update(change) {
    return new Promise((resolve, reject) => {
      const transaction = database.transaction("records", "readwrite");
      const store = transaction.objectStore("records");
      const request = store.get(key);
      let next;
      let result;
      let failure;
      request.onsuccess = () => {
        try {
          next = request.result;
          result = change(next);
          store.put(next, key);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => {
        state = next;
        render();
        resolve(result);
      };
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error("Local write aborted."));
    });
  }

  function run(action) {
    if (busy) return;
    busy = true;
    chooseRole.inert = true;
    controls.inert = true;
    Promise.resolve().then(action).then((message) => {
      status.textContent = message;
    }).catch((error) => {
      status.textContent = `Test operation failed. ${error.message}`;
    }).finally(() => {
      busy = false;
      chooseRole.inert = false;
      controls.inert = false;
    });
  }

  chooseRole.addEventListener("submit", (event) => {
    event.preventDefault();
    const role = roleInput.value;
    run(() => new Promise((resolve, reject) => {
      const transaction = database.transaction("records", "readwrite");
      const next = startReconciliation(role);
      transaction.objectStore("records").add(next, key);
      transaction.oncomplete = () => {
        state = next;
        render();
        resolve("Three synthetic test records ready.");
      };
      transaction.onabort = () => reject(transaction.error);
    }));
  });

  document.querySelector("#reset-reconciliation").addEventListener("click", () => run(() => {
    if (!window.confirm("Reset Phase 2B on this device? This deletes its Phase 2B test records and pending changes. Phase 2A data is kept.")) {
      return "Phase 2B reset canceled.";
    }

    return new Promise((resolve, reject) => {
      const transaction = database.transaction("records", "readwrite");
      transaction.objectStore("records").delete(key);
      transaction.oncomplete = () => {
        clearPreparedFile();
        if (pictureUrl) URL.revokeObjectURL(pictureUrl);
        pictureUrl = undefined;
        picture.removeAttribute("src");
        receiptInput.value = "";
        chooseRole.reset();
        edit.reset();
        selected = record.value;
        state = undefined;
        render();
        resolve("Phase 2B reset. Choose the role for this installation.");
      };
      transaction.onabort = () => reject(transaction.error ?? new Error("Reset aborted. Phase 2B test kept."));
    });
  }));

  record.addEventListener("change", () => {
    if (dirty()) {
      record.value = selected;
      status.textContent = "Save or discard the unsaved edit before switching records.";
      return;
    }
    selected = record.value;
    render();
  });
  edit.addEventListener("input", () => { discard.hidden = !dirty(); });
  edit.addEventListener("change", () => { discard.hidden = !dirty(); });
  discard.addEventListener("click", render);

  edit.addEventListener("submit", (event) => {
    event.preventDefault();
    run(async () => {
      const expectedId = currentRecord(state, selected).id;
      const image = receiptInput.files[0];
      let receipt = null;
      if (image) {
        if (!image.size || image.size > MAX_TEST_RECEIPT_BYTES) throw new Error("Use a mock receipt up to 256 KiB.");
        const base64 = receiptBase64(await image.arrayBuffer());
        await decodeReceipt(atob(base64), image.type);
        receipt = { name: image.name, type: image.type, base64 };
      }
      return update((draft) => {
        editRecord(draft, selected, expectedId, { text: text.value, deleted: false, receipt });
        return "Test record saved.";
      });
    });
  });

  document.querySelector("#delete-test-record").addEventListener("click", () => run(() => {
    requireSaved();
    if (!window.confirm(`Delete synthetic record ${selected}?`)) return "Deletion canceled.";
    const expectedId = currentRecord(state, selected).id;
    return update((draft) => {
      editRecord(draft, selected, expectedId, { deleted: true });
      return "Test deletion saved.";
    });
  }));

  function clearPreparedFile() {
    if (file) URL.revokeObjectURL(download.href);
    file = undefined;
    download.removeAttribute("href");
    download.removeAttribute("download");
    download.hidden = true;
    share.hidden = true;
  }

  prepare.addEventListener("click", () => run(async () => {
    requireSaved();
    const payload = JSON.stringify(makeExchange(state));
    const sha256 = await sha256Text(payload);
    const contents = JSON.stringify({ format: "gigbook-test-reconciliation", version: 1, payload, sha256 });
    if (new Blob([contents]).size > MAX_PACKAGE_BYTES) throw new Error("Test history exceeds the file size limit.");
    clearPreparedFile();
    const name = `gigbook-test-${state.role === "office" ? "return" : "changes"}.txt`;
    file = new File([contents], name, { type: "text/plain" });
    download.href = URL.createObjectURL(file);
    download.download = name;
    download.hidden = false;
    share.hidden = !(navigator.share && navigator.canShare?.({ files: [file] }));
    return `Prepared snapshot of saved revisions. SHA-256: ${sha256}`;
  }));

  // Invoke the system share sheet directly from the tap to retain user activation.
  share.addEventListener("click", async () => {
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = "Sharing failed. Use Download reconciliation file.";
    }
  });

  incoming.addEventListener("change", () => {
    const received = incoming.files[0];
    incoming.value = "";
    if (!received) return;
    run(async () => {
      requireSaved();
      if (received.size > MAX_PACKAGE_BYTES) throw new Error("Test file is too large.");
      const { format, version, payload, sha256 } = JSON.parse(await received.text()) ?? {};
      if (format !== "gigbook-test-reconciliation" || version !== 1 ||
          typeof payload !== "string" || await sha256Text(payload) !== sha256) {
        throw new Error("Unsupported test file or invalid checksum.");
      }
      const exchange = parseExchange(JSON.parse(payload));
      const revisions = exchange.revisions ?? Object.values(exchange.archive).flat();
      const images = new Map(revisions.filter((revision) => revision.receipt)
        .map(({ receipt }) => [`${receipt.type}:${receipt.base64}`, receipt]));
      for (const { base64, type } of images.values()) await decodeReceipt(atob(base64), type);
      const result = await update((draft) => applyExchange(draft, exchange));
      return `${result} SHA-256: ${sha256}`;
    });
  });

  const read = database.transaction("records").objectStore("records").get(key);
  read.onsuccess = () => {
    state = read.result;
    render();
    status.textContent = state ? "Phase 2B test records loaded." : "Choose the role for this installation.";
    setInterval(() => { if (state) refreshReminder(); }, 1000);
  };
  read.onerror = () => { status.textContent = "Could not read reconciliation test storage."; };
}

enableOfflineShell();
if ("indexedDB" in window) {
  openRecord();
} else {
  recordStatus.textContent = "Local database storage is unavailable.";
  document.querySelector("#reconciliation-status").textContent = recordStatus.textContent;
}
