import { displayImageBytes, INSPECTION_VERSION, inspectLocalFile } from "./local-inspector.js";

const DB_NAME = "image-forensics-studio";
const DB_VERSION = 2;
const IMAGE_STORE = "images";
const CASE_STORE = "case";
const ACTIVE_TARGET_KEY = "active-target";

let cachedDbPromise = null;

function openDatabase() {
  if (cachedDbPromise) return cachedDbPromise;
  const promise = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error("This browser does not provide local case storage."));
      return;
    }

    let blocked = false;
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (blocked) {
        request.transaction.abort();
        return;
      }
      if (!db.objectStoreNames.contains(IMAGE_STORE)) db.createObjectStore(IMAGE_STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(CASE_STORE)) db.createObjectStore(CASE_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
        db.close();
      };
      db.onclose = () => {
        if (cachedDbPromise === promise) cachedDbPromise = null;
      };
      resolve(db);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Close other tabs running this app to open updated local case storage."));
    };
    request.onerror = () => reject(request.error || new Error("Could not open local case storage."));
  }).catch((error) => {
    if (cachedDbPromise === promise) cachedDbPromise = null;
    throw error;
  });
  cachedDbPromise = promise;
  return promise;
}

async function withStores(names, mode, operation, retried = false) {
  const promise = openDatabase();
  const db = await promise;
  let transaction;
  try {
    transaction = db.transaction(names, mode);
  } catch (error) {
    if (error?.name === "InvalidStateError" && !retried) {
      if (cachedDbPromise === promise) cachedDbPromise = null;
      return withStores(names, mode, operation, true);
    }
    throw error;
  }
  return new Promise((resolve, reject) => {
    let request;
    let failure;
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(failure || transaction.error || new Error("Local case storage was cancelled."));
    try {
      request = operation(transaction);
    } catch (error) {
      failure = error;
      transaction.abort();
    }
  });
}

export function saveLocalImages(items) {
  if (!items.length) return Promise.resolve();
  return withStores([IMAGE_STORE], "readwrite", (transaction) => {
    const store = transaction.objectStore(IMAGE_STORE);
    const now = Date.now();
    for (const [index, item] of items.entries()) {
      store.put({
        id: item.id,
        name: item.filename,
        role: item.role,
        targetId: item.targetId,
        file: item.file,
        inspection: item.inspection,
        createdAt: item.createdAt ?? now,
        order: index,
        lastModified: item.file.lastModified,
      });
    }
  });
}

function inspectionNeedsRefresh(inspection) {
  return inspection?.version !== INSPECTION_VERSION ||
    (inspection.metadata?.format === "TIFF" && !inspection.previewBlob) ||
    (inspection.metadata?.format === "JPEG" && !inspection.strings?.jpeg_marker_counts);
}

export async function listLocalImages() {
  const records = await withStores([IMAGE_STORE], "readonly", (transaction) => transaction.objectStore(IMAGE_STORE).getAll());
  // getAll starts in primary-key order, which also breaks ties between older records.
  records.sort((left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0) || (left.order ?? 0) - (right.order ?? 0));
  const targetIds = new Set(records.filter(record => record.role === "suspect").map(record => record.id));
  const refreshed = [];
  const items = [];
  // Each refresh reads and hashes a whole image. Keep older cases from starting all the inspection workers at once.
  for (const record of records) {
    if (record.role !== "suspect" && !targetIds.has(record.targetId)) continue;
    const file = record.file instanceof File && record.file.name === record.name && record.file.lastModified === (record.lastModified ?? 0)
      ? record.file
      : new File([record.file], record.name, {
        type: record.file.type,
        lastModified: record.lastModified ?? 0,
      });
    let inspection = record.inspection;
    if (inspectionNeedsRefresh(inspection)) {
      try {
        inspection = await inspectLocalFile(file);
        refreshed.push({ id: record.id, inspection });
      } catch (error) {
        inspection = {
          metadata: { hashes: {}, parser_warning: `This saved image could not be inspected again: ${error.message}` },
        };
      }
    }
    items.push({
      id: record.id,
      filename: record.name,
      file,
      role: record.role,
      targetId: record.targetId,
      inspection,
      createdAt: record.createdAt ?? 0,
    });
  }
  if (refreshed.length) {
    try {
      await withStores([IMAGE_STORE], "readwrite", (transaction) => {
        const store = transaction.objectStore(IMAGE_STORE);
        for (const { id, inspection } of refreshed) {
          const lookup = store.get(id);
          lookup.onsuccess = () => {
            const saved = lookup.result;
            if (saved && inspectionNeedsRefresh(saved.inspection)) store.put({ ...saved, inspection });
          };
        }
      });
    } catch (error) {
      console.warn("Refreshed inspections could not be saved locally.", error);
    }
  }
  return items.map(item => ({ ...item, image_url: URL.createObjectURL(displayImageBytes(item)) }));
}

export function saveActiveTarget(id) {
  return withStores([IMAGE_STORE, CASE_STORE], "readwrite", (transaction) => {
    const lookup = transaction.objectStore(IMAGE_STORE).get(id);
    lookup.onsuccess = () => {
      if (lookup.result?.role === "suspect") {
        transaction.objectStore(CASE_STORE).put(id, ACTIVE_TARGET_KEY);
      }
    };
  });
}

export function readActiveTarget() {
  return withStores([CASE_STORE], "readonly", (transaction) => transaction.objectStore(CASE_STORE).get(ACTIVE_TARGET_KEY));
}

export function deleteLocalImages(ids) {
  return withStores([IMAGE_STORE, CASE_STORE], "readwrite", (transaction) => {
    const images = transaction.objectStore(IMAGE_STORE);
    for (const id of ids) images.delete(id);
    const caseStore = transaction.objectStore(CASE_STORE);
    const lookup = caseStore.get(ACTIVE_TARGET_KEY);
    lookup.onsuccess = () => {
      if (ids.includes(lookup.result)) caseStore.delete(ACTIVE_TARGET_KEY);
    };
  });
}

export function clearLocalImages() {
  return withStores([IMAGE_STORE, CASE_STORE], "readwrite", (transaction) => {
    transaction.objectStore(IMAGE_STORE).clear();
    transaction.objectStore(CASE_STORE).delete(ACTIVE_TARGET_KEY);
  });
}
