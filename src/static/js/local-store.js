const DB_NAME = "image-forensics-studio";
const DB_VERSION = 1;
const STORE_NAME = "images";

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open local case storage."));
  });
}

async function withStore(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let result;
    try { result = operation(store); } catch (error) { reject(error); db.close(); return; }
    transaction.oncomplete = () => { db.close(); resolve(result?.result); };
    transaction.onerror = () => { db.close(); reject(transaction.error || new Error("Local case storage failed.")); };
    transaction.onabort = () => { db.close(); reject(transaction.error || new Error("Local case storage was cancelled.")); };
  });
}

export function saveLocalImage(item) {
  return withStore("readwrite", (store) => store.put({
    id: item.id,
    name: item.filename,
    role: item.role,
    file: item.file,
    inspection: item.inspection,
    lastModified: item.file.lastModified,
  }));
}

export async function listLocalImages() {
  const records = await withStore("readonly", (store) => store.getAll());
  return (records || []).map((record) => {
    const file = new File([record.file], record.name, {
      type: record.file.type || "application/octet-stream",
      lastModified: record.lastModified || Date.now(),
    });
    return {
      id: record.id,
      session_id: "local-case",
      filename: record.name,
      file,
      image_path: record.id,
      image_url: URL.createObjectURL(file),
      role: record.role,
      inspection: record.inspection,
    };
  });
}

export async function clearLocalImages() {
  return withStore("readwrite", (store) => store.clear());
}
