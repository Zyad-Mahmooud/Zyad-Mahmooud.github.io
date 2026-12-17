// استيراد مكتبة JSZip لتكون متاحة داخل الـ Service Worker
importScripts('./lib/scripts/jszip.min.js');

const LEGACY_CACHE_PREFIX = 'zip-endpoints-cache-';
const DB_NAME = 'PluginsRegistryDB';
const DB_VERSION = 2;
const PLUGINS_STORE = 'installed_plugins';
const FILES_STORE = 'plugin_files';

// ترويسات صارمة لمنع أي تخزين مؤقت من قبل المتصفح
const STRICT_NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
  'Pragma': 'no-cache',
  'Expires': '0',
  'Surrogate-Control': 'no-store'
};

let dbPromise = null;

// ───────────── إدارة IndexedDB (قاعدة البيانات المحلية) ─────────────
// ───────────── رفع ملف واحد بأي نوع ─────────────

// ───────────── حذف ملف واحد ─────────────
async function deleteFile(event) {
  const { pathname } = event.data || {};
  try {
    const cleanPathname = new URL(pathname, self.location.origin).pathname;
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([FILES_STORE], 'readwrite');
      tx.objectStore(FILES_STORE).delete(cleanPathname);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    // حدّث last modify بتاع المشروع
    await touchProject(cleanPathname);
    reply(event, { type: 'FILE_DELETED', pathname: cleanPathname });
  } catch (e) {
    reply(event, { type: 'FILE_DELETE_ERROR', error: e.message });
  }
}

// ───────────── نسخ ملف واحد ─────────────
async function duplicateFile(event) {
  const { from, to } = event.data || {};
  try {
    const fromPath = new URL(from, self.location.origin).pathname;
    const toPath = new URL(to, self.location.origin).pathname;
    const record = await getFileFromDB(fromPath);
    if (!record) throw new Error('Source file not found: ' + fromPath);

    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([FILES_STORE], 'readwrite');
      tx.objectStore(FILES_STORE).put({
        ...record,
        pathname: toPath,
        endpointPrefix: getPrefixFromPath(toPath),
        cacheBustToken: generateCacheBustToken('1.0.0'),
        updatedAt: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await touchProject(toPath);
    reply(event, { type: 'FILE_DUPLICATED', from: fromPath, to: toPath });
  } catch (e) {
    reply(event, { type: 'FILE_DUPLICATE_ERROR', error: e.message });
  }
}

// ───────────── نسخ مشروع كامل ─────────────
async function duplicateProject(event) {
  const { from, to, newName } = event.data || {};
  try {
    const fromPrefix = normalizePrefix(from);
    const toPrefix = normalizePrefix(to);
    const db = await openDatabase();

    // 1. هات المشروع الأصلي
    const plugin = await new Promise((resolve, reject) => {
      const tx = db.transaction([PLUGINS_STORE], 'readonly');
      const req = tx.objectStore(PLUGINS_STORE).get(fromPrefix);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (!plugin) throw new Error('Project not found: ' + fromPrefix);

    // 2. هات كل ملفاته
    const files = await new Promise((resolve, reject) => {
      const tx = db.transaction([FILES_STORE], 'readonly');
      const req = tx.objectStore(FILES_STORE).index('byPrefix').getAll(fromPrefix);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    // 3. انسخهم كلهم بـ prefix جديد
    const now = Date.now();
    const newToken = generateCacheBustToken('1.0.0');
    await new Promise((resolve, reject) => {
      const tx = db.transaction([PLUGINS_STORE, FILES_STORE], 'readwrite');
      tx.objectStore(PLUGINS_STORE).put({
        ...plugin,
        endpointPrefix: toPrefix,
        name: newName || plugin.name + ' (copy)',
        cacheBustToken: newToken,
        createdAt: new Date(now).toISOString(),
        updatedAt: now
      });
      for (const f of files) {
        const newPath = toPrefix + f.pathname.slice(fromPrefix.length);
        tx.objectStore(FILES_STORE).put({
          ...f,
          pathname: newPath,
          endpointPrefix: toPrefix,
          cacheBustToken: newToken,
          updatedAt: now
        });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    reply(event, { type: 'PROJECT_DUPLICATED', from: fromPrefix, to: toPrefix, filesCount: files.length });
  } catch (e) {
    reply(event, { type: 'PROJECT_DUPLICATE_ERROR', error: e.message });
  }
}

// ───────────── helpers ─────────────
function getPrefixFromPath(pathname) {
  const parts = pathname.split('/').filter(Boolean);
  const scopePath = new URL(self.registration.scope).pathname;
  if (scopePath !== '/' && pathname.startsWith(scopePath)) {
    const scopedParts = pathname.slice(scopePath.length).split('/').filter(Boolean);
    if (scopedParts[0]?.startsWith('plg~')) {
      return `${scopePath}${scopedParts[0]}/`;
    }
  }
  if (pathname.startsWith('/projects/') && parts.length >= 2) return `/${parts[0]}/${parts[1]}/`;
  if (parts.length > 1) return `/${parts[0]}/`;
  return '/';
}

async function touchProject(pathname) {
  try {
    const prefix = normalizePrefix(getPrefixFromPath(pathname));
    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([PLUGINS_STORE], 'readwrite');
      const store = tx.objectStore(PLUGINS_STORE);
      const req = store.get(prefix);
      req.onsuccess = () => {
        if (req.result) store.put({ ...req.result, updatedAt: Date.now() });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (_) {}
}

async function uploadFile(event) {
  const { pathname, content, data, mimeType, contentType } = event.data || {};
  const rawContent = content ?? data;

  try {
    if (!pathname) throw new Error('pathname is missing');
    if (rawContent === undefined || rawContent === null) throw new Error('content is missing');

    const cleanPathname = new URL(pathname, self.location.origin).pathname;

    // ArrayBuffer / Blob / string -> ArrayBuffer
    let buffer;
    if (rawContent instanceof ArrayBuffer) {
      buffer = rawContent;
    } else if (rawContent instanceof Blob) {
      buffer = await rawContent.arrayBuffer();
    } else if (typeof rawContent === 'string') {
      buffer = new TextEncoder().encode(rawContent).buffer;
    } else if (rawContent instanceof Uint8Array) {
      buffer = rawContent.buffer;
    } else {
      throw new Error('Unsupported content type, use ArrayBuffer / Blob / string');
    }

    // /uploaded/app.js -> /uploaded/
    // /projects/my-site/index.html -> /projects/my-site/
    // /projects/my-site/assets/logo.png -> /projects/my-site/
    const parts = cleanPathname.split('/').filter(Boolean);
    let prefix = '/';
    if (cleanPathname.startsWith('/projects/') && parts.length >= 2) {
      prefix = `/${parts[0]}/${parts[1]}/`;
    } else if (parts.length > 1) {
      prefix = `/${parts[0]}/`;
    }

    const resolvedMime = mimeType || contentType || getMimeType(cleanPathname);
    const now = Date.now();

    const db = await openDatabase();
    await new Promise((resolve, reject) => {
      const tx = db.transaction([FILES_STORE, PLUGINS_STORE], 'readwrite');
      const filesStore = tx.objectStore(FILES_STORE);
      const pluginsStore = tx.objectStore(PLUGINS_STORE);

      filesStore.put({
        pathname: cleanPathname,
        endpointPrefix: normalizePrefix(prefix),
        mimeType: resolvedMime,
        version: '1.0.0',
        cacheBustToken: generateCacheBustToken('1.0.0'),
        updatedAt: now,
        data: buffer
      });

      // حدّث last modify بتاع المشروع عشان الـ Gallery يتحدث
      const getReq = pluginsStore.get(normalizePrefix(prefix));
      getReq.onsuccess = () => {
        const plugin = getReq.result;
        if (plugin) {
          pluginsStore.put({ ...plugin, updatedAt: now });
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    reply(event, { type: 'FILE_UPLOADED', pathname: cleanPathname, mimeType: resolvedMime, updatedAt: now });
  } catch (error) {
    reply(event, { type: 'FILE_UPLOAD_ERROR', error: error.message });
  }
}
function openDatabase() {
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      dbPromise = null;
      reject(request.error);
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains(PLUGINS_STORE)) {
        db.createObjectStore(PLUGINS_STORE, { keyPath: 'endpointPrefix' });
      }

      if (!db.objectStoreNames.contains(FILES_STORE)) {
        const filesStore = db.createObjectStore(FILES_STORE, { keyPath: 'pathname' });
        filesStore.createIndex('byPrefix', 'endpointPrefix', { unique: false });
      }
    };
  });

  return dbPromise;
}

function normalizePrefix(endpointPrefix) {
  const path = new URL(String(endpointPrefix), self.location.origin).pathname;
  return path.endsWith('/') ? path : `${path}/`;
}

function migrateLegacyPluginPrefixes() {
  const scopeUrl = new URL(self.registration.scope);
  if (scopeUrl.pathname === '/') return Promise.resolve();

  return openDatabase().then((db) => new Promise((resolve, reject) => {
    const transaction = db.transaction([PLUGINS_STORE, FILES_STORE], 'readwrite');
    const pluginsStore = transaction.objectStore(PLUGINS_STORE);
    const filesStore = transaction.objectStore(FILES_STORE);
    const pluginCursorRequest = pluginsStore.openCursor();

    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Migration transaction aborted'));

    pluginCursorRequest.onerror = () => transaction.abort();
    pluginCursorRequest.onsuccess = () => {
      const pluginCursor = pluginCursorRequest.result;
      if (!pluginCursor) return;

      const plugin = pluginCursor.value;
      const oldPrefix = normalizePrefix(plugin.endpointPrefix);
      if (!/^\/plg~[^/]+\/$/.test(oldPrefix) || oldPrefix.startsWith(scopeUrl.pathname)) {
        pluginCursor.continue();
        return;
      }

      const newPrefix = new URL(oldPrefix.slice(1), scopeUrl).pathname;
      pluginsStore.delete(oldPrefix);
      pluginsStore.put({ ...plugin, endpointPrefix: newPrefix });

      const fileCursorRequest = filesStore.index('byPrefix').openCursor(IDBKeyRange.only(oldPrefix));
      fileCursorRequest.onerror = () => transaction.abort();
      fileCursorRequest.onsuccess = () => {
        const fileCursor = fileCursorRequest.result;
        if (!fileCursor) return;

        const file = fileCursor.value;
        filesStore.delete(file.pathname);
        filesStore.put({
          ...file,
          pathname: newPrefix + file.pathname.slice(oldPrefix.length),
          endpointPrefix: newPrefix
        });
        fileCursor.continue();
      };

      pluginCursor.continue();
    };
  }));
}

function buildPathname(endpointPrefix, relativePath) {
  const normalizedPrefix = normalizePrefix(endpointPrefix);
  const cleanPath = String(relativePath).replace(/^\/+/, '');
  return new URL(normalizedPrefix + cleanPath, self.location.origin).pathname;
}

function generateCacheBustToken(version) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${version || '1.0.0'}-${Date.now().toString(36)}-${rand}`;
}

function clearFilesByPrefix(filesStore, endpointPrefix) {
  return new Promise((resolve, reject) => {
    const index = filesStore.index('byPrefix');
    const range = IDBKeyRange.only(endpointPrefix);
    const cursorReq = index.openKeyCursor(range);

    cursorReq.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) {
        filesStore.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        resolve();
      }
    };

    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

async function savePluginAndFiles(pluginData, fileRecords) {
  const db = await openDatabase();
  const normalizedPrefix = normalizePrefix(pluginData.endpointPrefix);
  const cacheBustToken = pluginData.cacheBustToken || generateCacheBustToken(pluginData.version);

  const normalizedPlugin = {
    ...pluginData,
    endpointPrefix: normalizedPrefix,
    cacheBustToken
  };

  return new Promise((resolve, reject) => {
    const transaction = db.transaction([PLUGINS_STORE, FILES_STORE], 'readwrite');
    const pluginsStore = transaction.objectStore(PLUGINS_STORE);
    const filesStore = transaction.objectStore(FILES_STORE);

    transaction.oncomplete = () => resolve(normalizedPlugin);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));

    clearFilesByPrefix(filesStore, normalizedPrefix)
      .then(() => {
        pluginsStore.put(normalizedPlugin);
        for (const fileRecord of fileRecords) {
          filesStore.put({
            ...fileRecord,
            endpointPrefix: normalizedPrefix,
            version: normalizedPlugin.version,
            cacheBustToken
          });
        }
      })
      .catch((err) => {
        transaction.abort();
        reject(err);
      });
  });
}

async function removePluginAndFiles(endpointPrefix) {
  const db = await openDatabase();
  const normalizedPrefix = normalizePrefix(endpointPrefix);

  return new Promise((resolve, reject) => {
    const transaction = db.transaction([PLUGINS_STORE, FILES_STORE], 'readwrite');
    const pluginsStore = transaction.objectStore(PLUGINS_STORE);
    const filesStore = transaction.objectStore(FILES_STORE);

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));

    pluginsStore.delete(normalizedPrefix);

    clearFilesByPrefix(filesStore, normalizedPrefix).catch((err) => {
      transaction.abort();
      reject(err);
    });
  });
}

async function getAllPlugins() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(PLUGINS_STORE, 'readonly');
    const store = transaction.objectStore(PLUGINS_STORE);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

async function getFileFromDB(pathname) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(FILES_STORE, 'readonly');
    const store = transaction.objectStore(FILES_STORE);
    const request = store.get(pathname);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

// ───────────── دورة حياة الـ SW ─────────────

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // إزالة أي caches قديمة إن وجدت لضمان الاعتماد الكامل على IndexedDB + Cache Busting
    if ('caches' in self) {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.startsWith(LEGACY_CACHE_PREFIX))
          .map((n) => caches.delete(n))
      );
    }
    await openDatabase();
    await migrateLegacyPluginPrefixes();
    await self.clients.claim();
  })());
});

// ───────────── استقبال الرسائل من الصفحة ─────────────

self.addEventListener('message', (event) => {
  const { type } = event.data || {};

  if (type === 'LOAD_ZIP') {
    event.waitUntil(loadZip(event));
  } else if (type === 'DELETE_ZIP') {
    event.waitUntil(deleteZip(event));
  } else if (type === 'LIST_PLUGINS') {
    event.waitUntil(listPlugins(event));
  } else if (type === 'UPLOAD_FILE' || type === 'CREATE_FILE') {
    event.waitUntil(uploadFile(event));
  } else if (type === 'DELETE_FILE') {
  event.waitUntil(deleteFile(event));
} else if (type === 'DUPLICATE_FILE') {
  event.waitUntil(duplicateFile(event));
} else if (type === 'DUPLICATE_PROJECT') {
  event.waitUntil(duplicateProject(event));
}
});

function reply(event, message) {
  if (event && event.source && typeof event.source.postMessage === 'function') {
    event.source.postMessage(message);
  }
}

// ───────────── استخراج manifest.json وتحديد الجذر ─────────────

function locateManifest(zip) {
  if (zip.files['manifest.json'] && !zip.files['manifest.json'].dir) {
    return { manifestEntry: zip.files['manifest.json'], rootFolder: '' };
  }

  const candidates = Object.keys(zip.files).filter((path) => {
    const entry = zip.files[path];
    if (!entry || entry.dir) return false;
    const parts = path.split('/').filter(Boolean);
    return parts.length === 2 && parts[1] === 'manifest.json';
  });

  if (candidates.length === 1) {
    const fullPath = candidates[0];
    const rootFolder = `${fullPath.split('/')[0]}/`;
    return { manifestEntry: zip.files[fullPath], rootFolder };
  }

  return { manifestEntry: null, rootFolder: '' };
}

// ───────────── فك الـ ZIP وتخزين الملفات والبيانات في IndexedDB ─────────────

async function loadZip(event) {
  const { zipFile, endpointPrefix } = event.data || {};

  try {
    if (!zipFile || !endpointPrefix) {
      throw new Error('zipFile or endpointPrefix is missing');
    }

    const normalizedPrefix = normalizePrefix(endpointPrefix);
    const arrayBuffer = await zipFile.arrayBuffer();
    const zip = await JSZip.loadAsync(arrayBuffer);

    const { manifestEntry, rootFolder } = locateManifest(zip);
    if (!manifestEntry) {
      reply(event, { type: 'ZIP_LOADED_ERROR', error: 'Invalid plugin: manifest.json not found' });
      return;
    }

    const manifestContent = await manifestEntry.async('text');
    let manifestData = {};
    try {
      manifestData = JSON.parse(manifestContent);
    } catch (_) {
      manifestData = { name: normalizedPrefix };
    }

    const version = manifestData.version || '1.0.0';
    const cacheBustToken = generateCacheBustToken(version);
    const jobs = [];
    const fileRecords = [];

    zip.forEach((relativePath, zipEntry) => {
      if (zipEntry.dir) return;

      const normalizedRelativePath =
        rootFolder && relativePath.startsWith(rootFolder)
          ? relativePath.slice(rootFolder.length)
          : relativePath;

      if (!normalizedRelativePath) return;

      jobs.push((async () => {
        const buffer = await zipEntry.async('arraybuffer');
        const pathname = buildPathname(normalizedPrefix, normalizedRelativePath);
        fileRecords.push({
          pathname,
          endpointPrefix: normalizedPrefix,
          mimeType: getMimeType(normalizedRelativePath),
          version,
          cacheBustToken,
          data: buffer
        });
      })());
    });

    await Promise.all(jobs);

    const savedPlugin = await savePluginAndFiles(
      {
        endpointPrefix: normalizedPrefix,
        name: manifestData.name || normalizedPrefix,
        version,
        description: manifestData.description || '',
        cacheBustToken,
        installedAt: new Date().toISOString()
      },
      fileRecords
    );

    reply(event, {
      type: 'ZIP_LOADED_SUCCESS',
      prefix: normalizedPrefix,
      cacheBustToken: savedPlugin.cacheBustToken,
      version: savedPlugin.version
    });
    console.log('تم فك الـ ZIP وتخزين الملفات والبيانات في IndexedDB مع Cache Busting بنجاح!');
  } catch (error) {
    console.error('خطأ أثناء معالجة ملف الـ ZIP:', error);
    reply(event, { type: 'ZIP_LOADED_ERROR', error: error.message || String(error) });
  }
}

// ───────────── حذف endpoints مثبتة من IndexedDB ─────────────

async function deleteZip(event) {
  const { endpointPrefix } = event.data || {};

  try {
    if (!endpointPrefix) {
      throw new Error('endpointPrefix is missing or undefined');
    }

    const normalizedPrefix = normalizePrefix(endpointPrefix);
    await removePluginAndFiles(normalizedPrefix);

    reply(event, { type: 'ZIP_DELETED', prefix: normalizedPrefix });
  } catch (error) {
    console.error('Delete Zip Error:', error.message);
    reply(event, { type: 'ZIP_DELETE_ERROR', error: error.message || String(error) });
  }
}

// ───────────── جلب قائمة الإضافات المثبتة (أمر /list) ─────────────

async function listPlugins(event) {
  try {
    const plugins = await getAllPlugins();
    reply(event, { type: 'PLUGINS_LIST', plugins });
  } catch (error) {
    reply(event, { type: 'PLUGINS_LIST_ERROR', error: error.message || String(error) });
  }
}

// ───────────── تقديم الملفات من IndexedDB + Cache Busting ─────────────

function buildPluginEndpointResponse(record) {
  const etag = `"${record.cacheBustToken || record.version || '1.0.0'}"`;
  return new Response(record.data, {
    status: 200,
    headers: {
      'Content-Type': record.mimeType,
      'ETag': etag,
      'X-Plugin-Cache-Bust': record.cacheBustToken || '',
      ...STRICT_NO_CACHE_HEADERS
    }
  });
}

function buildCacheBustedUrl(rawUrl) {
  const url = new URL(rawUrl);
  url.searchParams.set('_cb', `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  return url.toString();
}

async function fetchWithoutBrowserCache(request) {
  const headers = new Headers(request.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  headers.set('Pragma', 'no-cache');
  headers.set('Expires', '0');

  if (request.method === 'GET') {
    const bustedUrl = buildCacheBustedUrl(request.url);
    const init = {
      method: 'GET',
      headers,
      credentials: request.credentials,
      redirect: request.redirect,
      referrer: request.referrer,
      referrerPolicy: request.referrerPolicy,
      integrity: request.integrity,
      cache: 'no-store'
    };

    if (request.mode !== 'navigate') {
      init.mode = request.mode;
    }

    return fetch(bustedUrl, init);
  }

  return fetch(request, { cache: 'no-store' });
}

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') {
    event.respondWith(fetchWithoutBrowserCache(request));
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    event.respondWith(fetchWithoutBrowserCache(request));
    return;
  }

  event.respondWith((async () => {
    try {
      // مطابقة المسار الأساسي في IndexedDB مع تجاهل معاملات query string الخاصة بالـ cache busting
      const record = await getFileFromDB(url.pathname);
      if (record) {
        return buildPluginEndpointResponse(record);
      }
    } catch (err) {
      console.error('خطأ أثناء قراءة الملف من IndexedDB:', err);
    }

    // إذا لم يكن المسار ضمن endpoints الإضافات في IndexedDB، يتم جلبه مع كسر الكاش
    return fetchWithoutBrowserCache(request);
  })());
});

// ───────────── تحديد الـ Content-Type ─────────────

function getMimeType(filename) {
  const baseName = String(filename).split('/').pop() || '';
  const dotIndex = baseName.lastIndexOf('.');
  const ext = dotIndex > 0 ? baseName.slice(dotIndex + 1).toLowerCase() : '';

  const types = {
    'html': 'text/html; charset=utf-8',
    'htm': 'text/html; charset=utf-8',
    'css': 'text/css; charset=utf-8',
    'js': 'application/javascript; charset=utf-8',
    'mjs': 'application/javascript; charset=utf-8',
    'json': 'application/json; charset=utf-8',
    'png': 'image/png',
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'webp': 'image/webp',
    'gif': 'image/gif',
    'svg': 'image/svg+xml',
    'ico': 'image/x-icon',
    'woff': 'font/woff',
    'woff2': 'font/woff2',
    'ttf': 'font/ttf',
    'txt': 'text/plain; charset=utf-8',
    'wasm': 'application/wasm'
  };

  return types[ext] || 'application/octet-stream';
}
