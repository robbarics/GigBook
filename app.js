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
  };
  request.onsuccess = () => {
    database = request.result;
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
  const data = new TextEncoder().encode(JSON.stringify([text, name, type, base64]));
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
  return { record: { text, receipt: { name, type, bytes } }, sha256 };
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

enableOfflineShell();
if ("indexedDB" in window) {
  openRecord();
} else {
  recordStatus.textContent = "Local database storage is unavailable.";
}
