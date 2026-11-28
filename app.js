const offlineStatus = document.querySelector("#offline-status");
const recordStatus = document.querySelector("#record-status");
const attachmentStatus = document.querySelector("#attachment-status");
const form = document.querySelector("#record-form");
const fields = document.querySelector("#record-fields");
const recordText = document.querySelector("#record-text");
const receiptInput = document.querySelector("#receipt");
const preview = document.querySelector("#preview");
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
  previewUrl = receipt ? URL.createObjectURL(receipt.blob) : undefined;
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
      recordStatus.textContent = read.result ? "Saved record loaded." : "Ready to save a record.";
    };
  };
}

preview.addEventListener("error", () => {
  attachmentStatus.textContent = "Receipt selected. This image could not be previewed.";
});

receiptInput.addEventListener("change", () => {
  const file = receiptInput.files[0];
  if (!file) return;
  receipt = { blob: file.slice(0, file.size, file.type), name: file.name };
  showReceipt();
  recordStatus.textContent = "Receipt selected. Save the record to keep it.";
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  fields.disabled = true;
  try {
    const transaction = database.transaction("records", "readwrite");
    transaction.oncomplete = () => {
      fields.disabled = false;
      recordStatus.textContent = "Record saved on this device.";
    };
    transaction.onabort = () => {
      fields.disabled = false;
      recordStatus.textContent = "Save failed. The previous record is still stored.";
    };
    transaction.objectStore("records").put({ text: recordText.value, receipt }, "test");
  } catch {
    fields.disabled = false;
    recordStatus.textContent = "Could not save the local record.";
  }
});

enableOfflineShell();
if ("indexedDB" in window) {
  openRecord();
} else {
  recordStatus.textContent = "Local database storage is unavailable.";
}
