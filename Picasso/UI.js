function initEntrypoint(el) {
  window.Entrypoint = el.contentWindow;
  console.log("Entrypoint has been successfully reassigned");
}
(() => {
  const HOST_DB_NAME = 'PluginsHostDB';
  const HOST_DB_VERSION = 1;
  const STORE_NAME = 'kv_store';

  // ───────────── 1. IndexedDB في الـ Host ─────────────

  function openHostDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(HOST_DB_NAME, HOST_DB_VERSION);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'fullKey' });
          store.createIndex('byPluginId', 'pluginId', { unique: false });
        }
      };
    });
  }

  function makeFullKey(pluginId, key) {
    return `${pluginId}_${String(key)}`;
  }
  async function uninstallPlugin(pluginId) {
  // 1. احذف بيانات الإضافة
  await hostDeletePluginData(pluginId);
}
window.uninstallPlugin = uninstallPlugin;
  async function hostDeletePluginData(pluginId) {
  const db = await openHostDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('byPluginId');

    const request = index.openKeyCursor(
      IDBKeyRange.only(pluginId)
    );

    request.onsuccess = () => {
      const cursor = request.result;

      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };

    tx.oncomplete = () => {
      db.close();
      resolve(true);
    };

    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };

    tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}
  async function hostSet(pluginId, key, value) {
    const db = await openHostDB();
    const fullKey = makeFullKey(pluginId, key);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({
        fullKey,
        pluginId,
        key: String(key),
        value,
        updatedAt: Date.now()
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function hostDelete(pluginId, key) {
    const db = await openHostDB();
    const fullKey = makeFullKey(pluginId, key);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).delete(fullKey);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  async function hostGet(pluginId, key) {
    const db = await openHostDB();
    const fullKey = makeFullKey(pluginId, key);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(fullKey);
      req.onsuccess = () => resolve(req.result ? req.result.value : undefined);
      req.onerror = () => reject(req.error);
    });
  }

  async function hostGetPluginMap(pluginId) {
    const db = await openHostDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('byPluginId');
      const req = index.getAll(IDBKeyRange.only(pluginId));
      req.onsuccess = () => {
        const map = {};
        for (const item of req.result || []) {
          map[item.fullKey] = item.value;
        }
        resolve(map);
      };
      req.onerror = () => reject(req.error);
    });
  }

  // ───────────── 2. كود الـ Guest ─────────────

  function buildGuestBootstrapCode(pluginId, initialEntries) {
    const serializedEntries = JSON.stringify(initialEntries || {});
    const serializedPluginId = JSON.stringify(pluginId);

    return `
  (() => {
    // الـ pluginId جاي من الـ Host، متعتمدش على location.pathname
    // لان الـ iframe ممكن يكون about:blank او srcdoc
    const pluginID = ${serializedPluginId};
    const db = ${serializedEntries};

    let hostPort = null;
    let resolveReady;
    const readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    const pending = new Map();
    let counter = 0;

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (data && data.type === 'HOST_DATA_PORT' && Array.isArray(event.ports) && event.ports[0]) {
        hostPort = event.ports[0];
        hostPort.onmessage = (msgEvent) => {
          const { requestId, ok, result, error } = msgEvent.data || {};
          const resolver = pending.get(requestId);
          if (!resolver) return;
          pending.delete(requestId);
          clearTimeout(resolver.timeout);
          if (ok) resolver.resolve(result);
          else resolver.reject(new Error(error || 'Host storage error'));
        };
        hostPort.start();
        resolveReady();
      }
    });

    function postToHost(action, payload) {
      return readyPromise.then(() => {
        const requestId = 'req_' + (++counter) + '_' + Date.now();
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            pending.delete(requestId);
            reject(new Error('Host timeout: ' + action));
          }, 10000);
          pending.set(requestId, { resolve, reject, timeout });
          hostPort.postMessage({ requestId, pluginID, action, payload });
        });
      });
    }

    const Data = {
      set(key, value) {
        const cleanKey = String(key);
        const fullKey = pluginID + '_' + cleanKey;
        db[fullKey] = value;
        return postToHost('SET', { key: cleanKey, value });
      },
      get(key) {
        const cleanKey = String(key);
        const fullKey = pluginID + '_' + cleanKey;
        if (Object.prototype.hasOwnProperty.call(db, fullKey)) {
          return db[fullKey];
        }
        const val = postToHost('GET', { key: cleanKey });
        if (val !== undefined) {
          db[fullKey] = val;
        }
        return val;
      },
      has(key) {
         return this.keys().includes(key);
      },
      remove(key) {
        const cleanKey = String(key);
        const fullKey = pluginID + '_' + cleanKey;
        delete db[fullKey];
       postToHost('DELETE', { key: cleanKey });
        return true;
      },
      keys() {
        const prefix = pluginID + '_';
        return Object.keys(db)
          .filter(k => k.startsWith(prefix))
          .map(k => k.slice(prefix.length));
      },
      Data() {
        const prefix = pluginID + '_';
        const entriesObj = {};
        for (const fullKey of Object.keys(db)) {
          if (fullKey.startsWith(prefix)) {
            const cleanKey = fullKey.slice(prefix.length);
            entriesObj[cleanKey] = db[fullKey];
          }
        }
        return new Proxy(entriesObj, {
          get: (t, p) => {
            if (p === '__isDataProxy') return true;
            return t[p];
          },
          set: (t, p, v) => {
            if (typeof p === 'symbol') return false;
            t[p] = v;
            Data.set(String(p), v).catch(() => {});
            return true;
          },
          deleteProperty: (t, p) => {
            delete t[p];
            Data.remove(String(p)).catch(() => {});
            return true;
          },
          ownKeys: (t) => Reflect.ownKeys(t),
          getOwnPropertyDescriptor: (t, p) => ({
            configurable: true,
            enumerable: true,
            writable: true,
            value: t[p]
          })
        });
      }
    };

    Object.defineProperty(window, 'Data', {
      value: Object.freeze(Data),
      writable: false,
      configurable: false
    });
    Object.defineProperty(window, 'env', {
    configurable: false,
    enumerable: true,

    get() {
        try {
            if (window.parent !== window.self &&
                window.parent.Objects) {
                return window.parent.Objects;
            }
        } catch (error) {
            console.error("Cannot access parent Objects:", error);
        }

        return undefined;
    },

    set(val) {
        console.error("cannot redefine 'env'");
    }
});
    Object.defineProperty(window, 'context', {
    configurable: false,
    enumerable: true,

    get() {
        try {
            if (window.parent !== window.self &&
                window.parent.Entrypoint) {
                return window.parent.Entrypoint;
            }
        } catch (error) {
            console.error("Cannot access Entrypoint:", error);
        }

        return undefined;
    },

    set(val) {
        console.error("cannot redefine 'context'");
    }
});
    Object.defineProperty(window, 'contextDocument', {
    configurable: false,
    enumerable: true,

    get() {
        try {
            if (window.parent !== window.self &&
                window.parent.Entrypoint) {
                return window.parent.Entrypoint.document;
            }
        } catch (error) {
            console.error("Cannot access contextDocument:", error);
        }

        return undefined;
    },

    set(val) {
        console.error("cannot redefine 'context'");
    }
});
    if(typeof window.parent.onChange == "function") {
      Object.defineProperty(window, 'onChange', {
    configurable: false,
    enumerable: true,
    get() {
        try {
            if (window.parent !== window.self &&
                window.parent.Entrypoint) {
                return window.parent.onChange;
            }
        } catch (error) {
            console.error("Cannot redefine onChange:", error);
        }

        return undefined;
    },
    set(val) {
        console.error("cannot redefine 'onChange'");
    }
});
    }
    (async ()=>{
      const response = await fetch('./manifest.json');
    window.manifestData = await response.json();
    })();
    window.cssomOf = window.parent.cssomOf;
    Object.defineProperty(window,"manifest",{
      get: () => {
        if(manifestData) {
          return Object.freeze(window.manifestData);
        }
      },
      set: () => {
      console.error("cannot redefine manifest");
        return false;
      },
      enumerable: false,
      configurable: false
    });
    Object.defineProperty(window,"styleSheet",{
      get: ()=> {
        return window.parent.Entrypoint.sheetX;
      },
      set: ()=> {
        console.error("cannt redefine styleSheet");
      },
      configurable: false,
      enumerable: false
    });
    Object.defineProperty(window,"apis",{
      get: ()=> {
        return {
      contextDocument,
      styleSheet,
      onChange,
      manifest: window.manifestData ? Object.freeze(window.manifestData) : undefined,
      context,
      Data,
      env
    };
      },
      set: ()=> {
        console.error("cannt redefine apis");
      },
      configurable: false,
      enumerable: false
    });
    
  })();
`;
  }

  // ───────────── 3. إدارة الـ iframe من الـ Host ─────────────

  async function wireIframeFromHost(iframe) {
    const resolvedUrl = new URL(iframe.src, location.origin);
    const pluginId = resolvedUrl.pathname;

    const initialEntries = await hostGetPluginMap(pluginId);

    const doc = iframe.contentDocument;
    if (!doc) {
      console.warn('تعذر الوصول إلى contentDocument - تأكد ان الـ iframe same-origin');
      return;
    }

    // امنع تكرار الحقن لو الـ load ضرب مرتين
    if (doc.querySelector('script[data-picasso-bootstrap]')) return;

    const scriptEl = doc.createElement('script');
    scriptEl.setAttribute('data-picasso-bootstrap', '1');
    scriptEl.textContent = buildGuestBootstrapCode(pluginId, initialEntries);
    (doc.head || doc.documentElement).prepend(scriptEl);

    const channel = new MessageChannel();
    const portForHost = channel.port1;
    const portForGuest = channel.port2;

    portForHost.onmessage = async (event) => {
      const { requestId, action, payload } = event.data || {};
      if (!requestId || !action) return;
      try {
        if (action === 'SET') {
          await hostSet(pluginId, payload.key, payload.value);
          portForHost.postMessage({ requestId, ok: true, result: true });
        } else if (action === 'GET') {
          const value = await hostGet(pluginId, payload.key);
          portForHost.postMessage({ requestId, ok: true, result: value });
        } else if (action === 'DELETE') {
          await hostDelete(pluginId, payload.key);
          portForHost.postMessage({ requestId, ok: true, result: true });
        } else {
          throw new Error('Unknown action: ' + action);
        }
      } catch (err) {
        portForHost.postMessage({
          requestId, ok: false,
          error: err && err.message ? err.message : 'IndexedDB error'
        });
      }
    };

    portForHost.start();
    iframe.contentWindow.postMessage({ type: 'HOST_DATA_PORT' }, '*', [portForGuest]);
  }

  window.wireIframeFromHost = wireIframeFromHost;

  function mountPluginIframe(container, src) {
    const iframe = document.createElement('iframe');
    iframe.src = src;
    // مهم: لو شلت allow-same-origin مش هتعرف تحقن script بـ contentDocument
    // لو عايز عزل حقيقي، استخدم srcdoc + sandbox بدون same-origin
    // وهنا بنعتمد على الـ Data API مش على حجب window
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.addEventListener('load', () => {
      wireIframeFromHost(iframe).then(() => {
        console.log('نجحت تهيئة الإطار');
      }).catch((err) => {
        console.error('فشل تهيئة الإطار من الصفحة الحاضنة:', err);
      });
    });
    container.appendChild(iframe);
    return iframe;
  }

  window.mountPluginIframe = mountPluginIframe;
})();
function movable(el,options) {
  let startX = 0, startY = 0;
  let x = 0, y = 0;
  let raf = null;
  let dragging = false;

  el.style.position = "fixed";
  el.style.touchAction = "none";
  el.style.transition = "none";

  el.addEventListener("pointerdown", e => {
    if(e.target.matches("input")) return;
    if(options && options.containerMode) {
      if(el != e.target) return;
    }
    // 1. السحب بس لو الهدف هو العنصر الممرر نفسه، مش أي طفل جواه
    // دي اللي بتمنع الـ bubbling من الأطفال للـ parent
    

    // 2. زر أيسر بس، ومش بنسحب أصلاً
    if (e.button !== 0 || dragging) return;

    // 3. هنا بس بنوقف الـ bubbling، لأننا فعلاً هنسحب
    // مش بنوقفه لو الهدف مش العنصر نفسه
    e.preventDefault();
    e.stopPropagation();

    document.querySelectorAll("[data-higher]").forEach(item => {
      item.removeAttribute("data-higher");
    });

    el.setAttribute("data-higher", "true");

    dragging = true;

    startX = e.clientX - x;
    startY = e.clientY - y;

    // el.setPointerCapture(e.pointerId);
  });

  el.addEventListener("pointermove", e => {
    if (!dragging) return;
    if(options && options.containerMode) {
      if(el != e.target) return;
    }
    x = e.clientX - startX;
    y = e.clientY - startY;

    if (!raf) {
      raf = requestAnimationFrame(() => {
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        raf = null;
      });
    }
  });

  function stopDrag(e) {
    if(e instanceof Event && e.target.matches(".Search")) {
       return;
    }
    if(options && options.containerMode) {
      if(el != e.target) return;
    }
    if (!dragging) return;
    dragging = false;

    if (el.hasPointerCapture && el.hasPointerCapture(e.pointerId)) {
      if(options && options.containerMode) {
      if(el != e.target) return;
    }
      el.releasePointerCapture(e.pointerId);
    }
  }

  el.addEventListener("pointerup", stopDrag);
  el.addEventListener("pointercancel", stopDrag);
}

function setViewport(el) {
  document.getElementById("Preview").style[el.getAttribute("placeholder")] = el.value ? el.value+"px" : "";
}
function resizeEvent(method) {
  const win = Preview?.contentWindow;
  const type = String(method).toLowerCase().includes("width");
const dimension = type ? win.innerWidth : win.innerHeight;

var val = Math.floor(dimension) - 1;
if(document.getElementById("cssom-context").value == "Current Size") {
const mediaQuery = Entrypoint.Execute(`
(()=>{
const media = Paint.findQuery({
  condition: "(${method}: ${val}px)",
  Create: true
});
Paint.setSheet(media);
return media;
})();
`);
 } else {
   Entrypoint.Execute(`resetPaint()`);
 }
}
document.addEventListener("readystatechange",()=>{
if(document.readyState == "interactive") {
    var Preview = document.getElementById("Preview");
var method = document.getElementById("cssom-context-method");
Preview.contentWindow.addEventListener("resize",()=>{
  resizeEvent(method.value);
});
  }
});
function deleteNode(el) {
  Entrypoint.FBallTarget = Objects.targetElement;
  Entrypoint.actions.del(Objects.targetElement);
}
function deleteFromTree(e) {
  if(e.target.closest(".Node").node) {
     e.target.closest(".Node").node.dispatchEvent(new Event("click"));
    Entrypoint.actions.del(e.target.closest(".Node").node);
  }
}
function renderDOMCard(el,opt) {
  const NodeCard = render(`<div class="Node" draggable="true">
${opt && opt.render ? `<svg onclick="deleteFromTree(event)" xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="-5.0 -10.0 110.0 135.0">
 <path d="m29.125 44.793h-4.207l2.332 36.25c0.20703 3.582 3.207 6.375 6.793 6.375h31.918c3.582 0 6.582-2.793 6.793-6.375l2.332-36.25zm28.168 7.2891c0.042969-1.168 0.95703-2.082 2.168-2 1.168 0.042969 2.043 1.043 2 2.168l-1.082 22.332c-0.042968 1.082-0.95703 1.957-2.082 1.957h-0.082031c-1.168-0.042968-2.043-1.043-2-2.168zm-16.75-2c1.332-0.125 2.125 0.83203 2.168 2l1.082 22.293c0.042969 1.125-0.83203 2.125-2 2.168h-0.082031c-1.125 0-2.043-0.875-2.082-1.957l-1.082-22.332c-0.046875-1.1289 0.82812-2.1289 1.9961-2.1719z"/>
 <path d="m70.918 22.957h-5.207v-4.168l-0.003907-0.20703c0-3.332-2.707-6-6-6h-19.414c-3.293 0-6 2.668-6 6v4.375h-5.2109c-4.75 0-8.625 3.875-8.625 8.625v4.793c0 2.332 1.875 4.207 4.207 4.25h50.668c2.332-0.042969 4.207-1.918 4.207-4.25l0.003907-4.793c0-4.75-3.875-8.625-8.625-8.625zm-32.461-4.1641v-0.21094c0-1 0.83203-1.832 1.832-1.832h19.418c1 0 1.832 0.83203 1.832 1.832v4.375h-23.082z"/></svg> ` : ""
}
<input type="checkbox" onchange="joinOrLeave(this)" ${targets.some(part => el.matches(part.selectorText)) ? "checked" : ""}><b>${el.localName}</b>
</div>`);
       NodeCard.node = el;
       NodeCard.cssom = window?.Entrypoint?.cssomOf(el);
    NodeCard.addEventListener("click",(e)=>{
         if(typeof programs[NodeCard.node.localName] == "function") {
           programs[NodeCard.node.localName](el);
         }
        NodeCard.node.dispatchEvent(new Event("click"));

       });
    if(opt && opt.render) {
    }
       if(!Array.from(document.querySelectorAll(".Nodes .Node")).some(Card => Card.node == el)) {
          document.querySelector(".Nodes").appendChild(NodeCard);
        }
}

function switchView() {
  var w = document.querySelector('.viewport [placeholder="width"]');
  var h = document.querySelector('.viewport [placeholder="height"]');
  var currentWidth = w.value;
  var currentHeight = h.value;
  w.value = h.value;
  h.value = currentWidth;
  h.dispatchEvent(new Event("input"));
  w.dispatchEvent(new Event("input"));
}
function changeDisplayedItemsList(n) {
  var table = [
    document.querySelector("#items"),
    document.querySelector("#Components"),
    ];
  table[Number(n)].style.display = "flex";
  table[Number(n) ? 0 : 1].style.display = "none";
}
function closeItemsList() {
  var itemsList = document.querySelector("#items-list");
  itemsList.style.display == "flex" ? itemsList.style.display = "none" : itemsList.style.display = "flex";
  itemsList.style.display == "flex" ? itemsList.style.visibility = "visible" : itemsList.style.visibility = "hidden";
}

window.addEventListener("load",()=>{
const toggleItemsPanel = document.querySelector(".toggle-items-panels");
const arr = [
  document.querySelector("#items-list #items"),
  document.querySelector("#items-list #Components")
  ];
toggleItemsPanel.addEventListener("pointerdown",()=>{
  toggleItemsPanel.value == "0" ? toggleItemsPanel.value = "1" : toggleItemsPanel.value = "0";
  const item = arr[Number(toggleItemsPanel.value)];
  arr.forEach((com)=>{
    if(com) {
      com.style.display = "none";
    }
  });
  item.style.display = "flex";
});
document.querySelector("#items").addEventListener("dragstart",(e)=>{
  window.dragged = e.target.cloneNode(true);
  setTimeout(function() {
    document.querySelector("#items-list").style.display = "none";
  }, 400);
  Entrypoint.frameElement.focus();
});
document.querySelector("#Components").addEventListener("dragstart",(e)=>{
  window.dragged = e.target.cloneNode(true);
  setTimeout(function() {
    document.querySelector("#items-list").style.display = "none";
  }, 400);
  Entrypoint.frameElement.focus();
});
if(typeof onChange == "function") {
  onChange((e)=>{
    if(e.type == "DOM") {
      Entrypoint.document.querySelectorAll("*:not([data-function],style,*[data-function],head, script,meta, link,title,base)").forEach((el)=>{
    if(el) {
      renderDOMCard(el,{
        render: true
      });
    }
  });
    var dead = [...window.parent.document.querySelectorAll(".Nodes .Node")].filter(n => !n.node.isConnected);
    if(dead.length >= 1) {
      for (body of dead) {
        if(body) {
          body.parentElement.removeChild(body);
        }
      }
    }
    }
  });
}
window.parent.document.querySelector(".Nodes").addEventListener("click",(click)=>{
  if(click.target.matches(".Node")) {
    Picasso.history.shouldRecord = false;
    click.target.node.classList.add('Picasso-Targeting-highlight');
    setTimeout(function() {
      click.target.node.classList.remove('Picasso-Targeting-highlight');
      Picasso.history.shouldRecord = true;
    }, 800);
    var old = {...window.Objects};
    window.parent.Objects.targetElement = new Proxy(old.targetElement,{
        get: (t,p) => {
          return t[p];
        },
        set: (t,p,v) => {
          try {
            var oldValue = t[p];
              Entrypoint.Notification({
                target: t,
                prop: p,
                value: v,
                oldValue,
                trigger: "property",
                type: "DOM"
              });
          t[p] = v;
          } catch (e) {
            alert("DOM Error"+e);
          }
        }
      });
    window.parent.Objects.targetRule = new Proxy(old.targetRule,{
        get: (t,p) => {
          return t[p];
        },
        set: (t,p,v) => {
          try {
            var oldValue = t[p];
              Entrypoint.Notification({
                type: "CSSOM",
                trigger: window.Objects.trigger,
                rule: t.parentRule,
                prop: p,
                value: v,
                oldValue,
                isManuallySelected: true
              });
          t[p] = v;
          } catch (e) {
            alert("DOM Error"+e);
          }
        }
      });
  }
});
});
window.addEventListener("dragover", (e) => {
    e.preventDefault();
});
function openDOMEditor() {
  const el = document.querySelector("#DOMPatcher");
  el.style.display != "flex" ? el.style.display = "flex" : el.style.display = "none";
  el.style.transform = "";
}

function toggleCSSEditor() {
  document.querySelector("#css-editor").style.display != "flex" ? document.querySelector("#css-editor").style.display = "flex" : document.querySelector("#css-editor").style.display = "none";
  document.querySelector("#css-editor").style.transform = "";
}

function setTrans(val) {
  document.querySelector("#css-editor").style.opacity = `0.${val}`;
}
function render(txt) {
  var p = document.createElement("div");
  p.innerHTML = txt;
  return p.firstChild;
}
function toggleDOMTree() {
  var Tree = document.querySelector("#DOM-Tree");
  Tree.style.display != "flex" ? Tree.style.display = "flex" : Tree.style.display = "none";
  window.parent.document.querySelector(".Nodes").innerHTML = "";
  if(window.Entrypoint) {
    Entrypoint.document.querySelectorAll("*:not([data-function],style,*[data-function],head, script,meta, link,title,base)").forEach((el)=>{
    if(el) {
      renderDOMCard(el,{
        render: ["html","head","body"].includes(el.localName) ? false : true
      });
    }
  });
  }
}
var targets = [];
var oldTargetRule = undefined;
function joinOrLeave(el) {
  if(el.checked) {
    targets.push(el.parentElement.cssom[0].rule);
  } else {
    var i = targets.indexOf(el.parentElement.cssom[0].rule);
    delete targets[i];
  }
if(targets.length >= 1) {
    oldTargetRule = window.Objects.targetRule;
    window.Objects.targetRule = new Proxy({
      isMultiTargetProxy: "Yup 👍"
    },{
      get:(t,p)=>{
        return t[p];
      },
      set:(t,p,v)=>{
        const oldValue = t[p];
        t[p] = v;
        for (target of targets) {
          if(target) {
          const oldValue = target.style[p];
            target.style[p] = v;
          }
        }
        Entrypoint.Notification(new HistoryNode({
          type: "CSSOM",
          mode: "Multi-Element",
          isPackage: true,
          trigger: window.Objects.trigger,
          targets,
          prop: p,
          value: v,
          oldValue
        }));
      }
    });
    console.log("Multiple Targeting: middlewear has been activated");
  } else {
    Entrypoint.dispatchEvent(new Event("click",{
      clinetX: 0,
      clinetY: 0,
      pageY: 0,
      pageX: 0,
      screenX: 0,
      screenY: 0,
      x: 0,
      y: 0,
    }));
  }
}

async function Export() {
  try {
    function toJSX(html) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, "text/html");

      const attributeMap = {
        "class": "className",
        "for": "htmlFor",
        tabindex: "tabIndex",
        readonly: "readOnly",
        maxlength: "maxLength",
        colspan: "colSpan",
        rowspan: "rowSpan",
        autocomplete: "autoComplete",
        autofocus: "autoFocus"
      };

      const voidElements = new Set([
        "area", "base", "br", "col", "embed", "hr",
        "img", "input", "link", "meta", "param", "source", "track", "wbr"
      ]);

      function styleStringToObject(styleStr) {
        const obj = {};
        for (const decl of styleStr.split(";")) {
          const colonIdx = decl.indexOf(":");
          if (colonIdx === -1) continue;
          const prop = decl.slice(0, colonIdx).trim();
          const val = decl.slice(colonIdx + 1).trim();
          if (!prop || !val) continue;

          const camelProp = prop.startsWith("--")
            ? `'${prop.replace(/'/g, "\\'")}'`
            : prop.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

          obj[camelProp] = val.replace(/'/g, "\\'");
        }
        const entries = Object.entries(obj).map(([k, v]) => `${k}: '${v}'`);
        return entries.length ? `{{ ${entries.join(", ")} }}` : null;
      }

      function serializeNode(node) {
        if (node.nodeType === Node.TEXT_NODE) {
          return node.textContent
            .replace(/\{/g, "&#123;")
            .replace(/\}/g, "&#125;");
        }

        if (node.nodeType !== Node.ELEMENT_NODE) {
          return "";
        }

        const tag = node.tagName.toLowerCase();
        const props = [];

        for (const attr of node.attributes) {
          const rawName = attr.name.toLowerCase();
          const val = attr.value;

          if (rawName === "style") {
            const jsxStyle = styleStringToObject(val);
            if (jsxStyle) props.push(`style=${jsxStyle}`);
            continue;
          }

          const jsxName = attributeMap[rawName] || attr.name;
          const escapedVal = val.replace(/"/g, "&quot;");
          props.push(`${jsxName}="${escapedVal}"`);
        }

        const propString = props.length ? " " + props.join(" ") : "";

        if (voidElements.has(tag)) {
          return `<${tag}${propString} />`;
        }

        const children = Array.from(node.childNodes)
          .map(serializeNode)
          .join("");

        return `<${tag}${propString}>${children}</${tag}>`;
      }

      return Array.from(doc.body.childNodes)
        .map(serializeNode)
        .join("\n")
        .trim() || "<div />";
    }

    const archive = new JSZip();
    const assets = archive.folder("assets");
    const downloaded = new Map();
    let assetIndex = 0;

    function getExtension(url, type) {
      const mime = (type || "").split(";")[0].trim().toLowerCase();

      const extensions = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/gif": "gif",
        "image/svg+xml": "svg",
        "image/webp": "webp",
        "image/avif": "avif",
        "image/x-icon": "ico",
        "video/mp4": "mp4",
        "video/webm": "webm",
        "audio/mpeg": "mp3",
        "audio/mp4": "m4a",
        "audio/ogg": "ogg",
        "audio/wav": "wav",
        "application/pdf": "pdf"
      };

      if (extensions[mime]) return extensions[mime];

      try {
        const pathname = new URL(url).pathname;
        const match = pathname.match(/\.([a-z\d]{2,5})$/i);
        if (match) return match[1].toLowerCase();
      } catch (_) {}

      return "bin";
    }

    async function localizeURL(rawURL) {
      if (!rawURL || /^(data:|blob:|#|javascript:|mailto:|tel:)/i.test(rawURL.trim())) {
        return rawURL;
      }

      let absoluteURL;
      try {
        absoluteURL = new URL(rawURL, Entrypoint.document.baseURI).href;
      } catch (_) {
        return rawURL;
      }

      if (downloaded.has(absoluteURL)) {
        return downloaded.get(absoluteURL);
      }

      try {
        const response = await fetch(absoluteURL);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const blob = await response.blob();
        const extension = getExtension(absoluteURL, blob.type);
        const filename = `media-${++assetIndex}.${extension}`;

        assets.file(filename, blob);

        const localPath = `assets/${filename}`;
        downloaded.set(absoluteURL, localPath);
        return localPath;
      } catch (error) {
        console.warn("Picasso ZIP: Failed to include media:", absoluteURL, error);
        downloaded.set(absoluteURL, rawURL);
        return rawURL;
      }
    }

    async function localizeSrcset(value) {
      if (!value) return value;

      const entries = value.split(",");
      const localized = await Promise.all(
        entries.map(async (entry) => {
          const parts = entry.trim().split(/\s+/);
          if (!parts[0]) return entry;
          parts[0] = await localizeURL(parts[0]);
          return parts.join(" ");
        })
      );

      return localized.join(", ");
    }

    async function localizeCSS(css) {
      if (!css) return css;

      const regex = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
      const matches = [...css.matchAll(regex)];
      if (!matches.length) return css;

      let result = "";
      let lastIndex = 0;

      for (const match of matches) {
        const fullMatch = match[0];
        const rawValue = match[2].trim();
        const matchStart = match.index;
        const matchEnd = matchStart + fullMatch.length;

        result += css.slice(lastIndex, matchStart);
        const local = await localizeURL(rawValue);
        result += local !== rawValue ? `url("${local}")` : fullMatch;
        lastIndex = matchEnd;
      }

      result += css.slice(lastIndex);
      return result;
    }

    // Prepare DOM
    const DOM = new DOMParser().parseFromString(
      Entrypoint.document.body.outerHTML,
      "text/html"
    );

    DOM.querySelectorAll("[data-function], #picasso-ball-styles").forEach((el) =>
      el.remove()
    );

    // Collect media from DOM
    const mediaElements = DOM.querySelectorAll(
      "img, video, audio, source, track, iframe, embed, object, input[type='image']"
    );

    for (const element of mediaElements) {
      for (const attribute of ["src", "poster", "data"]) {
        if (element.hasAttribute(attribute)) {
          element.setAttribute(
            attribute,
            await localizeURL(element.getAttribute(attribute))
          );
        }
      }

      if (element.hasAttribute("srcset")) {
        element.setAttribute(
          "srcset",
          await localizeSrcset(element.getAttribute("srcset"))
        );
      }
    }

    // Collect inline background images
    for (const element of DOM.querySelectorAll("[style]")) {
      element.setAttribute(
        "style",
        await localizeCSS(element.getAttribute("style"))
      );
    }

    // Export CSS
    const tempSheet = Paint.exportSheet(Entrypoint.sheetX);
    Paint.Clean(tempSheet,Entrypoint.document);
    Paint.minify(tempSheet, {
      SupportsOnly: [
        "color",
        "font-family",
        "background-image"
      ],
      ignoreProps: [
        "--rule-id",
        "grid-template-areas",
        "grid-area",
        "display"
      ]
    });

    const rawCSS = Paint.exportSheet(tempSheet);
    const CSSCode = await localizeCSS(
      typeof rawCSS === "string" ? rawCSS : String(rawCSS || "")
    );

    const bodyHTML = DOM.body.innerHTML;
    const jsxContent = toJSX(bodyHTML);

    // HTML
    archive.file(
      "index.html",
      `<!DOCTYPE html>
<html lang="en-us">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <link rel="stylesheet" href="app.css" />
    <title>built with ♥️ by Picasso</title>
  </head>
  <body>
${bodyHTML}
  </body>
</html>`
    );

    // React Component
    archive.file(
      "Component.jsx",
      `import "./app.css";

function MyComponent() {
  return (
    <>
      ${jsxContent}
    </>
  );
}

export default MyComponent;
`
    );
    archive.file("app.css", Paint.exportSheet(tempSheet));

    // Express Server (serves from project root where index.html & assets live)
    archive.file(
      "Express.js",
      `const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static(__dirname));

app.listen(PORT, () => {
  console.log(\`You're Online! Visit http://localhost:\${PORT} to preview your website.\`);
});
`
    );

    archive.file(
      "package.json",
      JSON.stringify(
        {
          name: "express-static-server",
          version: "1.0.0",
          description: "خادم ويب محلي باستخدام Express.js لتقديم الملفات الثابتة",
          main: "Express.js",
          scripts: {
            start: "node Express.js"
          },
          dependencies: {
            express: "^4.19.2"
          },
          keywords: ["express", "static-server", "web-server"],
          author: "",
          license: "ISC"
        },
        null,
        2
      )
    );

    archive.file("run.sh", `npm install && npm start\n`);

    // Generate ZIP
    const data = await archive.generateAsync({ type: "blob" });
    const downloadLink = URL.createObjectURL(data);
    const a = document.createElement("a");

    a.href = downloadLink;
    a.download = `Picasso website ${Date.now()}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();

    setTimeout(() => URL.revokeObjectURL(downloadLink), 1000);
  } catch (e) {
    alert("Export Error:\n\n" + (e && e.stack ? e.stack : e));
  }
}
function resetHighlight() {
  const oldOnes = Entrypoint.document.getElementsByClassName("Picasso-Targeting-highlight");
  for(oldOne of oldOnes) {
    if(oldOne) {
      Picasso.history.shouldRecord = false;
      oldOne.classList.remove("Picasso-Targeting-highlight");
      Picasso.history.shouldRecord = true;
    }
  }
}
window.addEventListener("drag",(e)=>{
  resetHighlight();
 const el = document.querySelector("#Preview").contentDocument.elementFromPoint(
    Entrypoint.scrollX+e.x,
    Entrypoint.scrollY+e.y);
    Picasso.history.shouldRecord = false;
    el.classList.add("Picasso-Targeting-highlight");
});
window.addEventListener("dragend",()=>{
  resetHighlight();
   Picasso.history.shouldRecord = true;
});
function upload(file) {
  return URL.createObjectURL(file);
}
function togglePluginsList() {
  const plgsMg = document.querySelector("#plugins-manager");
  plgsMg.style.transform = "";
   plgsMg.style.display = plgsMg.style.display != "none" ? "none" : "flex";
}
function toggleSandbox(th) {
  th.parentElement.parentNode.parentNode.parentNode.removeChild(th.parentElement.parentNode.parentNode);
}
customElements.define("plugin-info",class PicassoPluginCard extends HTMLElement {
  connectedCallback() {
    this.addEventListener("click",(clickEv)=>{
      if(!clickEv.target.matches(".danger-zone")) {
        const plgsMg = document.querySelector("#plugin-player");
        const player = document.createElement("container");
        player.innerHTML = `<div id="plugin-player" style="display: flex;">
  <div class="whitespace">
    <nav style="display: flex;">
      <button class="close-items" onclick="toggleSandbox(this);">&times;</button>
      <img class="process-icon" src="${this.querySelector(".plugin-icon img").src}">
      <p class="process-name">${this.querySelector(".app-name").innerText}: <span class="app-name-description">${this.querySelector(".app-description").innerText}</span></p>
    </nav>
  </div>
  <iframe id="sandbox" src="/plugins/plg~uus907201"></iframe>
</div>`;
      document.querySelector("#players").appendChild(player);
      const iframe = player.querySelector("#sandbox");

iframe.addEventListener('load', () => {
    wireIframeFromHost(iframe)
        .then(() => console.log("Plugin initialized!"))
        .catch(console.error);
}, { once: true });
      iframe.src = this.querySelector("[endpoint]").getAttribute("endpoint");
      movable(player.firstChild);
      togglePluginsList();
    plgsMg.dispatchEvent(new Event("click"));
      }
    });
  }
});
document.addEventListener("readystatechange",(e)=>{
if(document.readyState == "interactive") {
movable(document.querySelector("#items-list"),{
  containerMode: true
});
movable(document.querySelector("#css-editor"),{
  containerMode: true
});
movable(document.querySelector("#DOMPatcher"),{
  containerMode: true
});
movable(document.querySelector("#plugins-manager"),{
  containerMode: true
});
movable(document.querySelector("#plugin-player"),{
  containerMode: true
});
movable(document.querySelector("#CSSOM-Context-Manager"),{
  containerMode: true
});
movable(document.querySelector("#Code-Editor"),{
  containerMode: true
});
movable(document.querySelector("#Settings-Panel"),{
  containerMode: true
});
  }
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then((registration) => {
    console.log('Service Worker registered successfully');
  });
}

async function o(file) {
  if (!navigator.serviceWorker.controller) {
    alert("يرجى الانتظار حتى يتم تفعيل الـ Service Worker أولاً وإعادة تحميل الصفحة.");
    return;
  }

  // إرسال الملف والبادئة الخاصة بالـ Endpoint الجديدة
  // مثلاً ستصبح الروابط تبدأ من: /app/
  navigator.serviceWorker.controller.postMessage({
    type: 'LOAD_ZIP',
    zipFile: file,
    endpointPrefix: `/plg~${String(Math.floor(Math.random()*6271882272272)).substring(1,23)}/`
  });
}

// استقبال الرد عند الانتهاء
navigator.serviceWorker.addEventListener('message', (event) => {
if (event.data.type == 'ZIP_LOADED_SUCCESS') {
    fetch(event.data.prefix+"manifest.json").then((res)=>{
      res.json().then((data)=>{
        renderPluginsList();
      });
    });
  }
});

function PluginsList() {
  fetch("/list").then((res)=>{
    res.text().then((Data)=>{
      console.log(Data);
    });
  });
}
function uploadPlugin() {
  const FileUploader = document.createElement("input");
  FileUploader.type = "file";
  FileUploader.multiple = true;
  FileUploader.click();
  FileUploader.addEventListener("change",()=>{
    for (const file of FileUploader.files) {
    if(file.type == "application/zip") {
      o(file);
    } else {
      alert("invalid zip");
    }
      }
  });
}
function SearchForPlugin(keyword) {
document.querySelectorAll("#plugins-list plugin-info").forEach((el)=>{
   if(String(keyword).length >= 1 && String(String(el.innerText).toLowerCase()).includes(String(keyword).toLowerCase())) {
      el.style.display = "flex";
    } else {
      el.style.display = "none";
    }
    if(String(keyword).length == 0) {
      el.style.display = "flex";
    }
  });
}

// دالة لجلب قائمة الإضافات المثبتة من الـ Service Worker
function getInstalledPlugins() {
  return new Promise((resolve, reject) => {
    // التأكد من أن الـ Service Worker يعمل ومسيطر على الصفحة
    if (!navigator.serviceWorker.controller) {
      return reject(new Error("الـ Service Worker غير مفعل أو لا يسيطر على الصفحة بعد."));
    }

    // إنشاء مستمع مؤقت للرسائل القادمة من الـ SW
    const messageHandler = (event) => {
      const { type, plugins, error } = event.data || {};

      if (type === 'PLUGINS_LIST') {
        // إزالة المستمع حتى لا يتكرر بلا داعٍ
        navigator.serviceWorker.removeEventListener('message', messageHandler);
        resolve(plugins); // إرجاع مصفوفة الإضافات
      } else if (type === 'PLUGINS_LIST_ERROR') {
        navigator.serviceWorker.removeEventListener('message', messageHandler);
        reject(new Error(error));
      }
    };

    navigator.serviceWorker.addEventListener('message', messageHandler);
    navigator.serviceWorker.addEventListener('message', (message)=>{
      console.log("message from zip manager",message.data);
    });

    // إرسال أمر الاستعلام للـ Service Worker
    navigator.serviceWorker.controller.postMessage({
      type: 'LIST_PLUGINS'
    });
  });
}
function unstallPlugin(el) {
  const pluginElement = el?.closest(".plugin");
  if (!pluginElement) {
    console.error("Plugin element (.plugin) not found!");
    return;
  }

  // استخراج بادئة الإضافة (مثل /plg~12345/) وليس مسار ملف التشغيل الكامل
  let endpointPrefix = pluginElement.getAttribute("data-prefix");
  if (!endpointPrefix) {
    const rawEndpoint = pluginElement.getAttribute("endpoint");
    if (!rawEndpoint) {
      console.error("Endpoint not found on element!");
      return;
    }
    const url = new URL(rawEndpoint, window.location.origin);
    const parts = url.pathname.split("/").filter(Boolean);
    endpointPrefix = parts.length ? `/${parts[0]}/` : rawEndpoint;
  }

  if (!confirm("Do You Want To Uninstall this plugin: \n\n"+pluginElement.querySelector(".app-name").innerText+": "+pluginElement.querySelector(".app-description").innerText)) {
    return;
  }

  const controller = navigator.serviceWorker?.controller;
  if (!controller) {
    console.error("Service Worker controller is not active!");
    return;
  }

  // إغلاق مشغل الإضافة إن كان يعرض نفس البادئة
  const activeFrame = document.querySelector("#plugin-player iframe");
  if (activeFrame?.src && new URL(activeFrame.src, window.location.origin).pathname.startsWith(endpointPrefix)) {
    activeFrame.closest("#plugin-player")?.parentElement?.remove();
  }

  pluginElement.closest("plugin-info")?.remove() || pluginElement.remove();

  controller.postMessage({
    type: "DELETE_ZIP",
    endpointPrefix
  });
  uninstallPlugin(endpointPrefix).then(()=>{
    console.log(endpointPrefix,"plugin data deleted");
  });
}


// ───────────── مثال على الاستخدام وعرضها في الواجهة ─────────────
async function renderPluginsList() {
  try {
    console.log("Rendering....");
    const listContainer = document.getElementById("plugins-list");
    listContainer.innerHTML = `<p class="nothingness">you have no installed Plugins 🧩 yet</p>`;

    const plugins = await getInstalledPlugins();
    listContainer.innerHTML = ""; // تفريغ القائمة قبل العرض

    if (!plugins || plugins.length === 0) {
      listContainer.innerHTML = `<p class="nothingness">you have no installed Plugins 🧩 yet</p>`;
      return;
    }

    plugins.forEach((plugin) => {
      console.log("Plugin loaded:", plugin);

      // بناء مسار الأيقونة بشكل سليم
      const cleanPrefix = plugin.endpointPrefix.endsWith('/') ? plugin.endpointPrefix : plugin.endpointPrefix + '/';
      const cleanIconPath = plugin.icon ? plugin.icon.replace(/^\//, '') : 'icon.png';
      const fullIconUrl = cleanPrefix + cleanIconPath;
      
      fetch(plugin.endpointPrefix+"manifest.json").then(function(res){
        res.json().then(function(plgJson){
          const plgWrapper = document.createElement("div");
          plgWrapper.innerHTML = `
        <plugin-info>
          <div class="plugin" endpoint="${plugin.endpointPrefix}${plgJson.entry}">
            <div class="plugin-icon center">
              <!-- استخدام onerror لعرض أيقونة افتراضية في حال لم تكن الصورة موجودة -->
              <img src="${plugin.endpointPrefix}${plgJson.icon}" alt="${plugin.app_name}">
            </div>
            <div class="info">
              <p class="app-name">${plgJson.app_name || "no name"}</p>
              <p class="app-description">${plgJson.description || "no description"}</p>
            </div>
<div onclick="unstallPlugin(this)" class="danger-zone center">&times;</div>
          </div>
        </plugin-info>
      `;
      var _$ = listContainer.appendChild(plgWrapper.firstElementChild);
      if(plgJson) {
        if(plgJson.permissions) {
          if(plgJson.permissions.StartUp == true) {
            _$.click();
          }
        }
      }
        });
      });
      // إدراج العنصر في القائمة بشكل صحيح وفوري
      console.log("-------------------");
    });

  } catch (error) {
    console.error("plg error",error);
    document.getElementById("plugins-list").innerHTML = `<p class="nothingness">you have no installed Plugins 🧩 yet</p>`;
  }
}
function setContext() {
  var context = document.getElementById("cssom-context");
  var method = document.getElementById("cssom-context-method");
  if(context.value != "Global") {
    Preview.contentWindow.dispatchEvent(new Event("resize"));
  } else {
    Entrypoint.Execute(`resetPaint()`);
  }
}
window.addEventListener("load",renderPluginsList);

function toggleContext() {
  const CCM = document.querySelector("#CSSOM-Context-Manager");
  getComputedStyle(CCM).display != "none" ? CCM.style.display = "none" : CCM.style.display = "flex";
  CCM.style.transform = "";
}
function toggleCodeEditor() {
  const CE = document.getElementById("Code-Editor");
  const win = CE.querySelector("#Code-Editor-frame").contentWindow;
  const isHidden = getComputedStyle(CE).display == "none";
  CE.style.transform = "";
  CE.style.display = isHidden ? "flex" : "none";
  if (!isHidden || !Entrypoint) return;

  const html = Entrypoint.exportHTML();
  const css = Entrypoint.exportCSS();

  win.isSyncing = true;
  try {
    win.HTMLEditor.setValue(html);
    win.CSSEditor.setValue(css);
  } finally {
    win.isSyncing = false;
  }
  win.HTMLEditor.refresh();
  win.CSSEditor.refresh();
}
window.addEventListener("picasso:ready",()=>{
  renderDOMCard(document.querySelector("#Preview").contentDocument.documentElement,{
        render: false
      });
  renderDOMCard(document.querySelector("#Preview").contentDocument.body,{
        render: false
      });
});

function CopyProjectCode() {
  var html = Entrypoint.exportHTML();
  var d = new DOMParser();
  var doc = d.parseFromString(html,"text/html");
  const styleTag = document.createElement("style");
  Paint.minify(Entrypoint.sheetX);
  Paint.Clean(
  Entrypoint.sheetX,
  Entrypoint.document.documentElement);
  styleTag.innerHTML = "\n"+Entrypoint.exportCSS();
  doc.title = "My Awesome Website";
  doc.head.appendChild(styleTag);
  navigator.clipboard.writeText(doc.documentElement.outerHTML).then(()=>{
    alert("Project Copied !");
  }).catch((e)=>{
    alert(e);
  });
}
function toggleSettings() {
  var sp = document.querySelector("#Settings-Panel");
  var isHidden = getComputedStyle(sp).display == "none";
  sp.style.transform = "";
  sp.style.display = isHidden ? "flex" : "none";
}
function setCodeMirrorTheme(theme) {
  document.querySelector("#Code-Editor-frame").contentWindow.setTheme(theme);
}
function updateRule(pseudo) {
  if(pseudo != "main") {
    var L = Objects.cssRules.filter(rule =>
  rule.isPseudo &&
  String(rule.pseudo).includes(String(pseudo).replaceAll(":", ""))
);
  if(L[0] && L[0].rule) {
    Objects.targetRule = L[0].rule.style;
  } else {
    if(!Objects.targetElement.classList[0]) {
        Objects.targetElement.classList.add(`${Objects.targetElement.localName}-${Math.random().toString(36).substring(2, 7)}`);
    }
    Objects.targetRule = Entrypoint.importRule("."+Objects.targetElement.classList[0]+pseudo);
  }
  } else {
    Objects.targetElement.dispatchEvent(new Event("click"));
  }
}
function undo() {
  if(Picasso.history.canUndo()) {
     Picasso.history.undo();
 }
}
function redo() {
  if(Picasso.history.canRedo()) {
     Picasso.history.redo();
 }
}