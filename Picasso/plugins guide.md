# Picasso Plugin Development — Complete Developer Guide

**الدليل الكامل لتطوير إضافات Picasso (مُراجَع على الكود المصدري)**

> [!NOTE]
> This guide was written by reading the actual source of the project
> (`sw.js`, `UI.js`, `index.html`, `lib/Core/bitcode-core.js`, `lib/Core/History.js`,
> `addons/Selector Parser/Paint.js`) and **not** only from the earlier documentation.
> Wherever the code behaves differently from `plugins environment.md`, the difference is called out
> with a **⚠ Differs from earlier docs** marker and collected in [section 13](#13-documentation-vs-implementation).
> Statements marked *(inferred)* come from reading the code and should be confirmed at runtime.

---

## Table of Contents

1. [Mental model](#1-mental-model)
2. [Package format (the ZIP)](#2-package-format-the-zip)
3. [`manifest.json` reference](#3-manifestjson-reference)
4. [Installation lifecycle](#4-installation-lifecycle)
5. [How plugin files are served](#5-how-plugin-files-are-served)
6. [Launching and closing plugins](#6-launching-and-closing-plugins)
7. [Plugin runtime and bootstrap timing](#7-plugin-runtime-and-bootstrap-timing)
8. [Environment interfaces (as implemented)](#8-environment-interfaces-as-implemented)
9. [The event catalogue (`onChange`)](#9-the-event-catalogue-onchange)
10. [Canvas internals reachable from a plugin](#10-canvas-internals-reachable-from-a-plugin)
11. [Change tracking, History and undo](#11-change-tracking-history-and-undo)
12. [Isolation model](#12-isolation-model)
13. [Documentation vs implementation](#13-documentation-vs-implementation)
14. [Pitfalls and safe patterns](#14-pitfalls-and-safe-patterns)
15. [Complete working example](#15-complete-working-example)
16. [Suggested core improvements](#16-suggested-core-improvements)
17. [Quick reference](#17-quick-reference)

---

## 1. Mental model

Picasso is made of three browsing contexts plus a Service Worker:

| Piece | File | Role |
| --- | --- | --- |
| **Host** | `index.html` + `UI.js` | The editor UI. Owns the plugin manager, the plugin player windows and the plugin storage database. |
| **Canvas** | `page.html` (iframe `#Preview`) + `bitcode-core.js` | The page being edited. Instruments the DOM/CSSOM and broadcasts every change. |
| **Plugin** | your `entry` page (iframe inside `#players`) | Your code. Gets globals injected by the host. |
| **Service Worker** | `sw.js` | Installs plugin ZIPs into IndexedDB and serves their files from `/plg~<ID>/`. |

```mermaid
flowchart LR
  subgraph Host["Host (index.html + UI.js)"]
    PM["Plugins manager"]
    HDB[("PluginsHostDB<br/>kv_store")]
  end
  SW["Service Worker (sw.js)"]
  RDB[("PluginsRegistryDB<br/>installed_plugins / plugin_files")]
  Canvas["Canvas iframe #Preview<br/>(page.html + bitcode-core.js)"]
  Plugin["Plugin iframe<br/>/plg~ID/entry"]

  PM -- "LOAD_ZIP / LIST_PLUGINS / DELETE_ZIP" --> SW
  SW <--> RDB
  SW -- "serves /plg~ID/*" --> Plugin
  Host -- "injects bootstrap script" --> Plugin
  Plugin -- "Data (MessageChannel)" --> HDB
  Plugin -- "context / env / styleSheet" --> Canvas
  Canvas -- "Notification → onChange callbacks" --> Plugin
```

Key consequences:

- A plugin is a small **web app served from IndexedDB** under a random path prefix.
- Plugin storage (`Data`) lives in the **host's** IndexedDB, reached through a `MessageChannel`.
- Everything the plugin knows about the editor arrives through globals injected **after** the plugin page has loaded ([section 7](#7-plugin-runtime-and-bootstrap-timing)).

---

## 2. Package format (the ZIP)

A plugin is a `.zip` file.

```text
my-plugin.zip
├── manifest.json        ← required
├── index.html           ← the "entry" page
├── icon.png             ← the "icon"
├── scripts/main.js
└── styles/main.css
```

Rules enforced by the installer (`locateManifest` in `sw.js`):

1. If `manifest.json` exists at the **ZIP root**, it is used and the ZIP root is the plugin root.
2. Otherwise the ZIP must contain **exactly one** file at the path `<folder>/manifest.json` (one level deep). `<folder>/` is then stripped from every path that starts with it.
3. Zero or more than one candidate → install fails with `Invalid plugin: manifest.json not found`.
4. Directory entries are skipped. Every other file is stored, whatever its size or type.

> [!WARNING]
> The upload button only accepts files whose `file.type` is exactly `"application/zip"`; anything else triggers `alert("invalid zip")`.
> Some browsers/operating systems report ZIPs as `application/x-zip-compressed`, which would be rejected.

> [!TIP]
> Zip the **contents** of the plugin folder (so `manifest.json` is at the root) rather than the folder itself.
> It avoids rule 2 and any `__MACOSX` side effects.

---

## 3. `manifest.json` reference

The manifest is read by **two different parts of the system**, and they do not read the same fields:

- **`sw.js`** reads it once at install time to build the registry record.
- **`UI.js`** fetches it again (`fetch(prefix + "manifest.json")`) every time the plugin list is rendered, to draw the card and to find the entry page.
- **The plugin itself** can read it at runtime through the `manifest` global ([8.7](#87-manifest--the-parsed-manifest)).

### 3.1 Fields

| Field | Type | Required in practice | Read by | Meaning |
| --- | --- | --- | --- | --- |
| `app_name` | string | **Yes** | `UI.js` | Title shown on the plugin card. If missing the card shows the text `undefined`. |
| `entry` | string | **Yes** | `UI.js` | Path of the HTML page to open, **relative to the plugin root**, without a leading `/`. |
| `icon` | string | **Yes** | `UI.js` | Path of the card icon, relative to the plugin root. There is **no fallback**: if missing, the image URL ends with `undefined` and the icon is broken. |
| `description` | string | Recommended | `sw.js` and `UI.js` | Card subtitle (2-line clamp). The card reads it from the manifest, so if missing it shows `undefined`. |
| `version` | string | Recommended | `sw.js` | Defaults to `"1.0.0"`. Used to build the cache-bust token and ETag. There is no version comparison or update logic. |
| `name` | string | Optional | `sw.js` | Stored in the registry record (`name`), defaults to the install prefix. **Not displayed** by the card (the card uses `app_name`). Used as the base name when a project is duplicated. |
| `permissions` | object | Optional | `UI.js` | See [3.2](#32-permissions). |
| *(any other key)* | any | Optional | the plugin | Ignored by the system but available (frozen) to your code via `manifest` / `apis.manifest`. Use it for author, homepage, your own settings schema, etc. |

### 3.2 `permissions`

The only permission implemented in this version of the code is:

| Key | Value | Effect |
| --- | --- | --- |
| `StartUp` | `true` (boolean) | After the plugin list is rendered, the plugin card is clicked programmatically, so the plugin **launches automatically** when the editor loads. |

The check is `permissions.StartUp == true`; use the boolean `true`.

> [!WARNING]
> `renderPluginsList()` runs on window `load` **and again after every successful plugin install**. Each run re-clicks every `StartUp` plugin, so installing a new plugin launches another copy of every startup plugin that is already running. Plugins marked `StartUp` should tolerate multiple instances (or detect an existing one).

### 3.3 Minimal and complete examples

Minimal (works):

```json
{
  "app_name": "Hello",
  "entry": "index.html",
  "icon": "icon.png",
  "description": "My first Picasso plugin"
}
```

Complete:

```json
{
  "name": "shape-motion",
  "app_name": "Shape Motion",
  "version": "1.2.0",
  "description": "Animate the selected element with ready-made motion presets.",
  "entry": "index.html",
  "icon": "assets/icon.png",
  "permissions": {
    "StartUp": false
  },
  "author": "Your Name",
  "homepage": "https://example.com"
}
```

### 3.4 Failure behaviour

| Problem | What happens |
| --- | --- |
| No `manifest.json` (or more than one candidate) | Install aborted: `ZIP_LOADED_ERROR`. |
| `manifest.json` is not valid JSON | Install **succeeds silently** with `name = prefix`; then the card never renders (`res.json()` rejects) and the plugin cannot be launched from the UI. |
| UTF-8 BOM at the start of the file | `JSON.parse` fails (see above). Save the file as UTF-8 **without BOM**. |
| `entry` starts with `/` | The URL becomes `/plg~ID//index.html` (double slash), which does not match the stored path, so the file is not found. |
| `entry` missing | Opens `/plg~ID/undefined`. |
| `entry` inside a sub-folder (e.g. `ui/index.html`) | The page opens, but the injected `manifest` global fails, because the bootstrap runs `fetch('./manifest.json')` relative to the **page**, not the plugin root ([8.7](#87-manifest--the-parsed-manifest)). **Keep the entry page at the plugin root.** |

> [!IMPORTANT]
> The registry record saved by the Service Worker contains only `endpointPrefix`, `name`, `version`, `description`,
> `cacheBustToken` and `installedAt`. Fields such as `app_name`, `icon`, `entry` and `permissions` are **not** copied into it;
> the UI always re-reads them from the stored `manifest.json`.

There is no schema validation, no `id`/`author`/`minVersion` handling and no permission enforcement beyond `StartUp`.

---

## 4. Installation lifecycle

1. The user clicks **upload** in the plugins manager (`uploadPlugin()`), which calls `o(file)` for each ZIP.
2. `o(file)` requires an active Service Worker controller (otherwise it alerts and aborts) and posts:

   ```js
   { type: "LOAD_ZIP", zipFile: file, endpointPrefix: "/plg~<random digits>/" }
   ```

3. `sw.js` (`loadZip`) unzips with JSZip, locates the manifest, builds one record per file and writes everything in **one transaction** to `PluginsRegistryDB`. Existing files under the same prefix are cleared first.
4. The SW replies `ZIP_LOADED_SUCCESS`; the host re-renders the plugin list.

### 4.1 Identity: the install prefix

Every upload gets a **new random prefix** (`/plg~123456789012/`). The prefix, not the manifest `name`, identifies an installation.

Consequences:

- Uploading the same ZIP twice creates **two independent installations**. There is no update-in-place.
- A plugin cannot know its prefix in advance → **always use relative URLs** inside the plugin.
- `Data` is keyed by the entry page path (which contains the prefix), so **reinstalling a plugin loses its `Data`** ([8.2](#82-data--plugin-storage)).

### 4.2 Storage layout

| Database | Store | Key | Content |
| --- | --- | --- | --- |
| `PluginsRegistryDB` (v2) | `installed_plugins` | `endpointPrefix` | `{ endpointPrefix, name, version, description, cacheBustToken, installedAt, updatedAt? }` |
| `PluginsRegistryDB` | `plugin_files` | `pathname` (index `byPrefix`) | `{ pathname, endpointPrefix, mimeType, version, cacheBustToken, data: ArrayBuffer, updatedAt? }` |
| `PluginsHostDB` (v1) | `kv_store` | `fullKey` (index `byPluginId`) | `{ fullKey, pluginId, key, value, updatedAt }` — the plugins' `Data` |

### 4.3 Uninstall

The red `×` on a card posts `DELETE_ZIP`. The SW deletes the registry record and every file under the prefix.

> [!WARNING]
> Uninstalling **does not delete** the plugin's rows in `PluginsHostDB`. Its `Data` remains orphaned forever (a new installation gets a new prefix and never sees it).

### 4.4 Other Service Worker commands

The host (or other tools) can also post: `LIST_PLUGINS` → `PLUGINS_LIST`, `UPLOAD_FILE` / `CREATE_FILE`, `DELETE_FILE`, `DUPLICATE_FILE`, `DUPLICATE_PROJECT`.
Replies are `postMessage`d back to the sender (`FILE_UPLOADED`, `FILE_DELETED`, `PROJECT_DUPLICATED`, …).

---

## 5. How plugin files are served

The Service Worker intercepts every `fetch`:

- Non-GET or cross-origin requests → passed through with `cache: "no-store"`.
- Same-origin GET → the **pathname** (query string ignored) is looked up in `plugin_files`. If found, it is returned with `200`, `Content-Type` from the table below, an `ETag`, and strict no-cache headers.
- Otherwise the request goes to the network with an extra `_cb=<token>` query parameter to defeat caches.

**MIME types** (by extension, case-insensitive):

| Extension | Content-Type |
| --- | --- |
| `html`, `htm` | `text/html; charset=utf-8` |
| `css` | `text/css; charset=utf-8` |
| `js`, `mjs` | `application/javascript; charset=utf-8` |
| `json` | `application/json; charset=utf-8` |
| `png`, `jpg`, `jpeg`, `webp`, `gif`, `svg`, `ico` | matching `image/*` |
| `woff`, `woff2`, `ttf` | `font/*` |
| `txt` | `text/plain; charset=utf-8` |
| `wasm` | `application/wasm` |
| **anything else** (`.map`, `.otf`, `.mp3`, `.mp4`, `.xml`, `.md`, `.avif`, …) | `application/octet-stream` |

> [!IMPORTANT]
> Because the path prefix is random, write `./scripts/main.js` or `scripts/main.js` — **never** `/scripts/main.js`.
> A leading `/` resolves against the editor's origin root, not your plugin.
> Host assets (for example `/lib/...`) are reachable because everything is same-origin, but you should not depend on them.

---

## 6. Launching and closing plugins

- Clicking a plugin card (anywhere except the red `×`) creates a new floating **player window** inside `#players`: a draggable container with a close button and an `<iframe id="sandbox">` whose `src` is `prefix + entry`.
- **Every click creates a new instance.** Two instances of the same plugin can run at the same time. They share the same `Data` namespace but each has its **own in-memory cache** ([8.2](#82-data--plugin-storage)).
- The iframe `load` event triggers the bootstrap injection ([section 7](#7-plugin-runtime-and-bootstrap-timing)).
- Closing the window removes the iframe. **Nothing unsubscribes your `onChange` callbacks** ([8.5](#85-onchange--event-subscription)).
- `permissions.StartUp: true` auto-launches the plugin on editor load ([3.2](#32-permissions)).

---

## 7. Plugin runtime and bootstrap timing

The host (`wireIframeFromHost` in `UI.js`) does this on the iframe's **`load`** event:

1. Computes `pluginId = new URL(iframe.src).pathname` (for example `/plg~123456789012/index.html`).
2. Reads all existing `Data` rows for that id from `PluginsHostDB` (**asynchronous**).
3. Creates a `<script data-picasso-bootstrap>` and prepends it to the plugin's `<head>`; it runs immediately and defines the globals.
4. Creates a `MessageChannel`, keeps one port and sends the other to the plugin via `postMessage({ type: "HOST_DATA_PORT" })`.

> [!CAUTION]
> **The globals do not exist while your page is parsing, nor in your `window.onload`.**
> The injection happens after the plugin window's `load` event and after an IndexedDB read. Code such as
> `Data.get("x")` at the top of `main.js` will throw `ReferenceError`.
> The current code **does not fire any "ready" event** inside the plugin, so wait for the globals yourself:

```js
// Resolves once the host has injected the environment.
function picassoReady() {
  return new Promise((resolve) => {
    (function check() {
      if ("Data" in window) resolve();
      else setTimeout(check, 20);
    })();
  });
}

picassoReady().then(init);
```

Also note:

- The injection is guarded by `script[data-picasso-bootstrap]`, so it happens only once per document.
- Navigating inside the iframe to another page of your plugin does **not** re-wire storage unless the host fires `load` handling again (the card launcher uses `{ once: true }`).
- `contextDocument`, `manifest`, `cssomOf`, `apis`, `onChange` are also created by the bootstrap and share this timing.

---

## 8. Environment interfaces (as implemented)

### Overview

The bootstrap defines these properties on the plugin's `window` (all non-configurable, non-writable; assigning logs an error):

| Global | Kind | Value |
| --- | --- | --- |
| `context` | getter | `window.parent.Entrypoint` — the **canvas window** |
| `contextDocument` | getter | `window.parent.Entrypoint.document` — **undocumented before** |
| `env` | getter | `window.parent.Objects` — the current selection state (`undefined` until the first canvas event) |
| `Data` | frozen object | Storage methods ([8.2](#82-data--plugin-storage)) |
| `onChange` | getter | `window.parent.onChange`. **Defined only if it already exists when the bootstrap runs.** |
| `styleSheet` | getter | `window.parent.Entrypoint.sheetX` — the canvas stylesheet. **Named `styleSheet`, not `sheet`.** |
| `manifest` | getter | The parsed, frozen manifest ([8.7](#87-manifest--the-parsed-manifest)) — **undocumented before** |
| `cssomOf` | function | `window.parent.cssomOf` ([8.8](#88-cssomof)) — **undocumented before** |
| `apis` | getter | A **new object each time**: `{ contextDocument, styleSheet, onChange, manifest, context, Data, env }` |

> [!NOTE]
> `apis` does **not** contain `cssomOf`, and there is no `apis.sheet`. Reading `apis` evaluates the bare identifier `onChange`; if `onChange` was not defined, reading `apis` throws `ReferenceError`.

---

### 8.1 `context` — the canvas window

`context` is the canvas `Window`. Use it to reach the edited page:

```js
const doc = context.document;           // same as contextDocument
const all = doc.querySelectorAll("*");
```

Cross-realm rules (the canvas and the plugin are different JavaScript realms):

- `el instanceof HTMLElement` is **false** for canvas elements when evaluated in the plugin. Use `el.nodeType === 1`, or `el instanceof context.HTMLElement`.
- Create canvas nodes with `context.document.createElement(...)` rather than your own `document`.
- Method calls on canvas objects go through the canvas's **instrumented prototypes**, so they are tracked ([section 11](#11-change-tracking-history-and-undo)).

`context` also exposes the canvas's own helpers (`Paint`, `exportHTML()`, `importCSS()`, …) — see [section 10](#10-canvas-internals-reachable-from-a-plugin).

---

### 8.2 `Data` — plugin storage

`Data` is a **frozen plain object** (not a function) with these members:

| Member | Returns | Real behaviour |
| --- | --- | --- |
| `Data.set(key, value)` | `Promise<true>` | Updates the in-memory cache **immediately**, then persists through the host. Rejects on host error or after a **10 s** timeout. |
| `Data.get(key)` | value, **or a Promise** | Returns the cached value synchronously **if the key is known**. For an unknown key it returns a **Promise** and caches that Promise ([see pitfall](#pitfall-1-datagetmissing-key)). |
| `Data.has(key)` | `boolean` | `true` if the key is in the cache. Works from the cache only. |
| `Data.remove(key)` | `true` | Removes from the cache immediately; the host deletion is fire-and-forget (no Promise returned). |
| `Data.keys()` | `string[]` | Keys of this plugin. **Named `keys`, not `key`.** |
| `Data.Data()` | `Proxy` | The "interactive" object. **Called as `Data.Data()`, not `Data()`.** |

⚠ **Differs from earlier docs:** `Data()` is not callable, `Data.key()` does not exist, and `env.Data.Data()` (in `plugins environment.md`) is wrong — `Data` is a global, not a property of `env`.

**Namespace.** The storage namespace is the **entry page pathname**, for example `/plg~482910331877/index.html`. The row key is `<pluginId>_<key>`.

- Two different plugins can never collide.
- A plugin with two different entry pages has two namespaces.
- Reinstalling creates a new prefix → empty `Data`.

**Initial snapshot.** When the bootstrap runs it receives **all** of the plugin's rows at once. Later `get` calls on existing keys are therefore synchronous.

**Values.** Values travel through `MessageChannel.postMessage` and are saved with IndexedDB, so any **structured-cloneable** value works (strings, numbers, booleans, plain objects, arrays, `Date`, `Map`, `Set`, `ArrayBuffer`, typed arrays, `Blob`, …), not only JSON.
Functions and DOM nodes (`HTMLDivElement`, `CSSRule`, …) cannot be cloned: `Data.set` will **reject**, but the cache has already been updated, so the value looks stored until the page reloads.

**The `Data.Data()` proxy** is a snapshot object of this plugin's keys:

```js
const data = Data.Data();
data.username = "Ana";   // → Data.set("username", "Ana")
delete data.username;    // → Data.remove("username")
```

Only **top-level** assignments and deletions are persisted. `data.settings.theme = "x"` mutates the object in memory but is **not** saved; re-assign `data.settings = {...}` or call `Data.set("settings", settings)`.

**Instances.** Each plugin instance keeps its own cache. A value written by instance A is not visible to instance B until B is reloaded.

Recommended read pattern:

```js
function load(key, fallback) {
  return Data.has(key) ? Data.get(key) : fallback;   // has() first, always
}
```

---

### 8.3 `env` — selection state

`env` is `window.parent.Objects`, a plain object that the **canvas replaces wholesale** (`window.parent.Objects = {…}`) on canvas events.

| Property | Real type | Notes |
| --- | --- | --- |
| `env.targetElement` | `Element` (possibly a `Proxy`) | The element of the **last handled canvas event** |
| `env.targetRule` | **Proxy around a `CSSStyleDeclaration`** | The declaration block (`rule.style`) of the primary matched rule |
| `env.cssRules` | `Array<{ styleSheet, selectorText, rule, index, isPseudo }>` | Descriptors of matching rules; the actual `CSSStyleRule` is `.rule` |
| `env.event` | `string` | The event **type name** (`"click"`, …), not an `Event` object |

**Lifecycle**

- Before the first canvas interaction `env` is `undefined`. Always guard: `if (!env) return;`.
- Because the object is replaced, **never cache `env`**; read `env.xxx` at the moment you need it.
- The canvas listens in capture phase to **every** `on*` event type of an input element (click, mouseover, mousemove, focus, keydown, …) on elements outside `[data-function]` and refreshes `env` each time *(inferred from `bitcode-core.js`)*. So `env.targetElement` means "last element that received an event", which is usually, but not strictly, "the clicked element". For real selection logic, listen with `onChange` and filter on `e.type === "click"`.
- `undo`/`redo` replaces the whole `documentElement` ([section 11](#11-change-tracking-history-and-undo)); references you stored become **detached**.

**`env.targetRule` is a declaration, not a rule**

```js
const rule = env.targetRule;

rule.backgroundColor = "tomato";          // ✔ proxy `set` trap → change event → History
rule.setProperty("color", "white");       // ✔ also tracked (patched setProperty)
rule.getPropertyValue("color");           // ✔ functions are bound to the declaration
rule.removeProperty("color");             // ✔ tracked

rule.style;                               // ✘ undefined — a declaration has no `.style`
rule.parentRule;                          // ✔ the owning CSSStyleRule
rule.parentRule.selectorText;             // ✔ e.g. ".box"
```

⚠ **Differs from earlier docs:** the docs show `rule.style.setProperty(...)`. That throws `TypeError` here.

**Which rule is "primary"?** The core takes `matchedRules[0]`, the **first** match in this order: the editor's own sheet (`sheetX`/current `CSSInsertEngine`) first, then `document.styleSheets`; inside each sheet, source order (rules nested in `@media` come right after their group). Sheets `items.css`, `Components.css`, `defaults.css`, `none.css`, `reset.css` are ignored.
⚠ The earlier docs say the strongest rule is `rules[rules.length - 1]`; the code uses index `0` and does not compute specificity.

**Side effect of reading the selection.** If no rule matches the element, the canvas **modifies the page**: it adds a class (`<tag>-<timestamp>`) when the element has no class, and creates an empty `.<firstClass> {}` rule in the editor stylesheet. Merely interacting with an unstyled element therefore changes the document.

**Multi-element mode.** When several nodes are ticked in the DOM tree, `env.targetRule` is replaced with a proxy over `{ isMultiTargetProxy: "Yup 👍" }`. Assignments are applied to every ticked rule, but **reads return nothing useful** and `setProperty` is not available. Detect it:

```js
if (env.targetRule.isMultiTargetProxy) { /* assignment-only mode */ }
```

**`targetElement` may be a Proxy.** After the user selects a node from the DOM tree, the host assigns `new Proxy(element, { get: (t,p) => t[p], … })`. Consequences *(inferred)*:

- Property reads (`tagName`, `classList`, `id`) work.
- Method calls such as `getAttribute()` / `closest()` run with `this === proxy` and can throw `Illegal invocation`.
- `env.targetElement === someElement` is `false`.

Prefer property access, or re-resolve the element with `contextDocument.querySelector(...)`.

---

### 8.4 `styleSheet` — the canvas stylesheet

`styleSheet` is `Entrypoint.sheetX`: a constructable `CSSStyleSheet` created in the canvas and adopted by the canvas document (or a `<style id="Paint-Emergency-CSSEngine">` sheet on browsers without constructable stylesheets). It is **live**, and it is seeded with empty `html {}` and `body {}` rules.

```js
for (const rule of styleSheet.cssRules) console.log(rule.cssText);

styleSheet.insertRule(".card { padding: 12px }", styleSheet.cssRules.length);  // tracked
styleSheet.deleteRule(0);                                                      // tracked
styleSheet.replaceSync(cssText);                                               // tracked (replaces all)
```

Notes:

- ⚠ Earlier docs call this interface `sheet`. In the plugin it is `styleSheet` (and `apis.styleSheet`).
- `env.targetRule` belongs to the **current insertion sheet** (`CSSInsertEngine`). When the CSSOM-context feature is set to a media query (`Paint.setSheet(mediaRule)`), new rules and matches are resolved in that context; `Paint.restore()` returns to `sheetX`.
- Use `styleSheet` for stylesheet-wide work (search, insert, delete rules, inspectors) and `env.targetRule` for the current selection.

---

### 8.5 `onChange` — event subscription

```js
onChange(callback);   // callback(event)
```

Real behaviour (`bitcode-core.js`): `onChange` simply **pushes** `callback` into the shared array `window.parent.functionsList`. The canvas function `Notification(obj)` then loops over that array and calls every function synchronously with `obj`.

What that means for you:

| Aspect | Behaviour |
| --- | --- |
| Return value | none — **no unsubscribe** |
| Filtering | none — you receive **everything** (see [section 9](#9-the-event-catalogue-onchange)) |
| Timing | **synchronous**, during the operation that caused the event |
| Errors | A callback that **throws aborts the loop**; every listener registered after it (other plugins included) is skipped for that event. Always wrap callbacks in `try/catch`. |
| Lifetime | Callbacks stay registered after your window closes. Guard against detached windows. |
| Re-entrancy | DOM/CSSOM changes you make **inside** a callback run natively without notification or History recording (a guard flag is set while notifying). |
| Performance | You are called inside canvas operations and on pointer events. Keep callbacks tiny; defer work with `requestAnimationFrame` or a debounce. |

`onChange` exists **only if** `window.parent.onChange` was a function when the bootstrap ran. In normal use the canvas is already loaded, so it is.

A safe wrapper:

```js
function safe(fn) {
  return (e) => {
    try {
      if (!window.frameElement || !window.frameElement.isConnected) return; // window was closed
      fn(e);
    } catch (err) {
      console.error("[my-plugin]", err);
    }
  };
}
onChange(safe((e) => { /* … */ }));
```

---

### 8.6 `apis`

A convenience bundle. Because it is a getter returning a **fresh object each time**, destructure once:

```js
const { context, contextDocument, styleSheet, onChange, manifest, Data, env } = apis;
```

Caveat: `env` inside that object is the value at the moment of reading, and it goes stale (see [8.3](#83-env--selection-state)). Use the global `env` when you need the live value.

---

### 8.7 `manifest` — the parsed manifest

The bootstrap runs `fetch('./manifest.json')` (relative to the **plugin page URL**) and stores the result in `window.manifestData`; `manifest` returns `Object.freeze(manifestData)`.

- The fetch is asynchronous: right after `Data` appears, `manifest` may not be ready, and the getter references an undeclared variable, so it can throw `ReferenceError`. `apis.manifest` is safe and returns `undefined` until ready.
- If the entry page is not at the plugin root, the fetch returns 404 and `manifest` never works.

```js
async function waitManifest() {
  while (!window.manifestData) await new Promise(r => setTimeout(r, 20));
  return window.manifestData;
}
```

---

### 8.8 `cssomOf`

`cssomOf(element)` returns the same descriptor array as `env.cssRules`, computed on demand for **any** canvas element:

```js
const hits = cssomOf(contextDocument.querySelector(".hero"));
// hits[0] → { styleSheet, selectorText, rule: CSSStyleRule, index, isPseudo }
hits[0].rule.style.setProperty("opacity", "0.8");   // here `.rule.style` is correct
```

---

## 9. The event catalogue (`onChange`)

Every object delivered to your callback has a `type`.

### 9.1 DOM mutations — `type: "DOM"`

Produced by the instrumented DOM methods.

| `trigger` | `method` values | Important fields |
| --- | --- | --- |
| `ADD` | `appendChild`, `insertBefore`, `append`, `prepend`, `before`, `after`, `insertAdjacentElement`, `insertAdjacentHTML`, `insertAdjacentText` | `parent` / `target`, `node`, `addedNodes`, `referenceNode`, `position`, `cssRules` |
| `move` | `appendChild`, `insertBefore` on a node that already had a parent | `previousParent`, `previousNextSibling` |
| `del` | `removeChild`, `remove` | `node`, `parent` / `targetParent`, `previousNextSibling` |
| `replace` | `replaceChild`, `replaceWith`, `outerHTML` | `oldNode`, `newNode` / `newNodes`, `newValue` |
| `clone` | `cloneNode` | `source`, `clone`, `deep` |
| `attr-add` / `attr-update` / `attr-del` | `setAttribute`, `removeAttribute`, `setAttributeNode`, `removeAttributeNode`, `toggleAttribute` | `target`, `attrName`, `oldValue`, `newValue` |
| `class` | class-list changes | `target` plus class details |
| `text` | `textContent` | `target`, `oldValue`, `newValue` |
| `html` | `innerHTML` | `target`, `oldValue`, `newValue`, `cssRules` |
| `property` | property writes through the `targetElement` proxy | `target`, `prop`, `value`, `oldValue` |
| `addNode`, `paste` | editor actions (drag & drop, paste) | `target` (parent), `addedNode` |

### 9.2 CSSOM mutations — `type: "CSSOM"`

| `trigger` | Source (`method`) | Important fields |
| --- | --- | --- |
| `ADD` | `insertRule` | `targetSheet`, `index`, `newRule`, `newRuleText` |
| `del` | `deleteRule` | `targetSheet`, `index`, `deletedRule`, `deletedRuleText` |
| `replace` | `replace`, `replaceSync` | `targetSheet`, `text` |
| `style` | `setProperty`, `cssText` | `rule`, `parentStyleSheet`, `prop`, `oldValue`, **`Value`** (capital V), **`Priority`**, `oldPriority`, `targetStyle` |
| `style-del` | `removeProperty` | `targetStyle`, `parentRule`, `property`, `oldValue`, `removedValue` |
| *(from the `targetRule` proxy)* | `rule.prop = value` | `target`, `cssRules`, `prop`, `value`, `oldValue`, `rule`, `event`, `trigger`, `propType` |

> [!NOTE]
> Field naming is not uniform: the `setProperty` event uses `Value`/`Priority`, the proxy event uses `value`. Handle both if you inspect values.

### 9.3 Raw interaction events — `type: "<eventName>"`

For every browser event the canvas listens to (`click`, `mousedown`, `mouseover`, `keydown`, `focus`, `input`, …):

```js
{ type: "click", target: Element, event: Event, cssRules: Array /* descriptors, like env.cssRules */ }
```

- Events whose target has `data-function` are ignored.
- `drop` is delivered about 10 ms late (after the drop handler finishes).
- This is a high-frequency stream. **Always filter by `type`.**

### 9.4 Typical filters

```js
onChange(safe((e) => {
  if (e.type === "click")              onSelect(e.target, e.cssRules);
  else if (e.type === "DOM")           onDomChanged(e);
  else if (e.type === "CSSOM")         onCssChanged(e);
}));
```

---

## 10. Canvas internals reachable from a plugin

Because `context` is the real canvas window, everything the canvas defines globally is callable. These are the ones used by the editor itself:

| Via `context.` | Purpose |
| --- | --- |
| `exportHTML(indent?)` | Clean HTML of the page (editor helper nodes removed). |
| `exportCSS()` | Serialised editor stylesheet. |
| `importHTML(html)` | Replaces the whole `documentElement` and pushes a History entry. |
| `importCSS(css)` | `sheetX.replaceSync(css)` and pushes a History entry. |
| `importRule(selector)` | Gets/creates a rule declaration for a selector. |
| `cssomOf(el)` | Matching rule descriptors (see [8.8](#88-cssomof)). |
| `Paint` | The CSS engine helper: `getMatched`, `getCSSObj(selector, {Create:true})`, `findRule`, `addRule`, `deleteRule`, `createSheet`, `exportSheet`, `updateSheet`, `minify`, `Clean`, `findQuery`, `setSheet`, `restore`, `root.set/get/delete`, `deepCloneNodeWithStyles`, … |
| `sheetX`, `CSSInsertEngine` | The editor sheet / the sheet currently receiving new rules. |
| `actions` | Editor actions (`copy`, `del`, …) used by the instrumentation. |
| `Notification(obj)` | Broadcasts `obj` to all `onChange` callbacks (see [section 11](#11-change-tracking-history-and-undo)). |
| `Execute(code)` | `eval(code)` **inside the canvas realm**. Powerful; use sparingly. |

And from the host, through `window.parent`:

| Via `window.parent.` | Purpose |
| --- | --- |
| `Picasso.history` | The string-based History object ([section 11](#11-change-tracking-history-and-undo)). |
| `Entrypoint`, `Objects`, `functionsList`, `cssomOf`, `onChange` | The same objects the bootstrap wraps. Prefer the injected globals. |

> [!IMPORTANT]
> None of the items above are part of a documented, versioned contract. Treat them as **internal APIs**: they can change. The six injected interfaces (plus `contextDocument`, `manifest`, `cssomOf`) are the intended surface.

---

## 11. Change tracking, History and undo

**Instrumentation.** `bitcode-core.js` replaces many native methods *on the canvas realm's prototypes* (`Node`, `Element`, `CharacterData`, `CSSStyleSheet`, `CSSGroupingRule` family, `CSSStyleDeclaration`, `innerHTML`/`outerHTML`/`textContent` setters, …). Every mutation made on canvas objects — by the user, by Picasso, **or by your plugin through `context`** — emits a `DOM`/`CSSOM` event.

**History is string-based** (`lib/Core/History.js`): entries are `{ html, css, method, time }` strings. On change it records, then (debounced with delay 0) serialises the page and pushes a new entry. `undo()`/`redo()` call `importHTML`/`importCSS`, which **replace the entire document element**.

Implications for plugins:

1. After undo/redo **all element references are stale** (detached nodes). Re-query after changes instead of caching nodes.
2. Each tracked mutation costs a serialisation. Batch your writes.
3. DOM/CSSOM changes made inside an `onChange` callback are **not tracked** (re-entrancy guard).

**Making several edits one undo step.** `History` understands three synthetic triggers. Emit them through the canvas:

```js
context.Notification({ trigger: "beforeChange", method: "my-plugin: align" });

// … synchronous batch of edits …

context.Notification({ trigger: "afterChange", method: "my-plugin: align" });
```

Keep the batch **synchronous**: any `await` lets the debounce timer flush a partial entry.

**History API** (`window.parent.Picasso.history`): `canUndo()`, `canRedo()`, `undo()`, `redo()`, `push(entry)`, `begin(m)`, `record(m)`, `commit(m)`, `flush()`, `clear()`, `reset()`, and the fields `Stack`, `index`. The host UI also sets `Picasso.history.shouldRecord` while dragging to suspend recording.

---

## 12. Isolation model

- The plugin iframe is **same-origin** with the editor. When a plugin is launched from its card the iframe is created **without** a `sandbox` attribute. The helper `mountPluginIframe()` does add `sandbox="allow-scripts allow-same-origin"`, but it is not the path used by the card launcher.
- A plugin can therefore reach `window.parent`, the host DOM, other plugins' iframes, `localStorage`, and the databases directly. Nothing in the current code blocks that.
- `Data`'s per-plugin namespace exists to **prevent accidental key collisions**, not to provide security isolation.
- The only enforced "permission" is `StartUp`.

Write plugins as cooperative guests: keep to the injected interfaces, and do not store anything outside `Data`.

---

## 13. Documentation vs implementation

| Topic | Earlier docs say | The code does |
| --- | --- | --- |
| Stylesheet interface | `sheet` | Global is **`styleSheet`**; `apis.styleSheet`. No `sheet`. |
| `Data()` | Callable: `const data = Data();` | `Data` is a frozen object. Use **`Data.Data()`**. |
| `env.Data.Data()` (in `plugins environment.md`) | Data lives under `env` | `Data` is a **global**; `env` has no `Data`. |
| Key listing | `Data.key()` | **`Data.keys()`** |
| `Data.get(missing)` | Implicitly `undefined` | Returns a **Promise** and poisons the cache ([Pitfall 1](#pitfall-1-datagetmissing-key)). |
| Serializable values | JSON-like | Any **structured-cloneable** value; cache accepts non-cloneable values then persistence rejects. |
| `env.targetRule` | `CSSStyleRule` (examples use `rule.style.*`) | Proxy over a **`CSSStyleDeclaration`**; `rule.style` is `undefined`; owning rule is `rule.parentRule`. |
| Strongest rule | `rules[rules.length - 1]` | **`matchedRules[0]`** (first match in engine order). |
| `env.cssRules` | Array of rules | Array of **descriptors** `{ styleSheet, selectorText, rule, index, isPseudo }`. |
| `env.event` | An `Event` | A **string** (event type). |
| `env.targetElement` | The selected element | The **last event target**; may be a **Proxy**. |
| `onChange` | "Reactivity for state changes" | A global **event bus** that also carries every raw interaction event; subscribe-only, synchronous, no unsubscribe. |
| `apis` | Groups the six interfaces | Contains `contextDocument, styleSheet, onChange, manifest, context, Data, env`; fresh object per read. |
| Undocumented | — | `contextDocument`, `manifest`, `cssomOf` exist. |
| Isolation | "Own execution environment separated through an iframe" | Same-origin iframe; `sandbox` attribute only on the helper path. |
| Manifest | "manifest and entry point must be configured" | Fields consumed: `app_name`, `entry`, `icon`, `description`, `version`, `name`, `permissions.StartUp`. |

---

## 14. Pitfalls and safe patterns

### Pitfall 1: `Data.get(missing key)`

```js
const v = Data.get("never-saved");   // a Promise, not undefined
if (!v) { /* never runs: a Promise is truthy */ }
Data.has("never-saved");             // now true (the Promise was cached)
```

Always test with `has()` **before** the first `get()` of a key:

```js
const theme = Data.has("theme") ? Data.get("theme") : "dark";
```

### Pitfall 2: reading globals too early

See [section 7](#7-plugin-runtime-and-bootstrap-timing). Use `picassoReady()`.

### Pitfall 3: absolute URLs inside the plugin

`/scripts/main.js` → wrong. `./scripts/main.js` → right.

### Pitfall 4: `rule.style` on `env.targetRule`

Use `env.targetRule.color = …` or `env.targetRule.setProperty(…)`. Use `.rule.style` only on `env.cssRules[i]` / `cssomOf()` descriptors.

### Pitfall 5: a throwing `onChange` callback

It silently disables later listeners for that event. Wrap everything in `try/catch`.

### Pitfall 6: stale nodes after undo/redo

Do not store canvas nodes across user actions; store selectors or re-read `env`.

### Pitfall 7: heavy work in `onChange`

You run inside canvas operations. Debounce/`requestAnimationFrame`.

### Pitfall 8: multi-target mode

Check `env.targetRule.isMultiTargetProxy` before reading values.

### Pitfall 9: `instanceof` across frames

Use `nodeType` or `context.HTMLElement`.

### Pitfall 10: relying on `StartUp` once

It re-launches after each install ([3.2](#32-permissions)).

---

## 15. Complete working example

```text
color-tool/
├── manifest.json
├── index.html
├── icon.png
└── scripts/
    └── main.js
```

**`manifest.json`**

```json
{
  "name": "color-tool",
  "app_name": "Color Tool",
  "version": "1.0.0",
  "description": "Change the background color of the selected element.",
  "entry": "index.html",
  "icon": "icon.png",
  "permissions": { "StartUp": false }
}
```

**`index.html`**

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Color Tool</title>
</head>
<body>
  <label>Background <input type="color" id="bg"></label>
  <p id="info">Click an element in the canvas.</p>
  <script src="./scripts/main.js"></script>
</body>
</html>
```

**`scripts/main.js`**

```js
// 1) Wait for the host to inject the environment.
function picassoReady() {
  return new Promise((resolve) => {
    (function check() {
      if ("Data" in window) resolve();
      else setTimeout(check, 20);
    })();
  });
}

// 2) Never let one callback break the other listeners.
function safe(fn) {
  return (e) => {
    try {
      if (!window.frameElement || !window.frameElement.isConnected) return;
      fn(e);
    } catch (err) {
      console.error("[color-tool]", err);
    }
  };
}

picassoReady().then(() => {
  const input = document.getElementById("bg");
  const info  = document.getElementById("info");

  // 3) Settings: use has() before get().
  if (!Data.has("settings")) {
    Data.set("settings", { lastColor: "#ff0000" }).catch(console.error);
  }
  const settings = Data.get("settings");
  input.value = settings.lastColor;

  // 4) Read the selection at the moment you need it.
  function currentRule() {
    const rule = window.env && env.targetRule;
    if (!rule || rule.isMultiTargetProxy) return null;
    return rule;
  }

  // 5) Write through the proxy → tracked by History.
  input.addEventListener("input", () => {
    const rule = currentRule();
    if (!rule) return;
    rule.backgroundColor = input.value;

    settings.lastColor = input.value;
    Data.set("settings", settings).catch(console.error);
  });

  // 6) React to clicks only (onChange is a firehose).
  onChange(safe((e) => {
    if (e.type !== "click") return;
    const hit = e.cssRules && e.cssRules[0];           // descriptor
    info.textContent = hit
      ? `${e.target.localName} → ${hit.selectorText}`
      : `${e.target.localName} (no rule yet)`;
    const rule = currentRule();
    if (rule && rule.backgroundColor) input.value = toHex(rule.backgroundColor);
  }));
});

function toHex(cssColor) {
  const c = document.createElement("canvas").getContext("2d");
  c.fillStyle = cssColor;
  return c.fillStyle;           // normalised "#rrggbb" for opaque colors
}
```

Zip the **contents** of `color-tool/` and upload it from the plugins manager.

---

## 16. Suggested core improvements

These are not required to write plugins today, but each one removes a trap described above:

1. **`Data.get`**: return `undefined` for unknown keys (or expose an explicit `Data.getAsync`), and never cache the Promise.
2. **Ready signal**: dispatch a `picasso:plugin-ready` event (or provide `window.picassoReady`) after injection and after `manifest` loads.
3. **`Notification()`**: wrap each callback in `try/catch` so one plugin cannot break the others (and History).
4. **`onChange`**: return an unsubscribe function, accept an optional type filter, and drop callbacks of closed plugin windows.
5. **Uninstall**: delete the plugin's rows from `PluginsHostDB` (by `byPluginId`).
6. **`env`**: expose the owning `CSSStyleRule` (for example `env.targetRuleObject`), make `event` the real `Event`, and bind functions in the `targetElement` proxy.
7. **Manifest**: validate it at install time and persist `app_name`, `icon`, `entry`, `permissions` in the registry record; apply defaults for missing `icon`/`description`.
8. **StartUp**: launch each startup plugin once per page session.
9. **Docs**: rename or alias `styleSheet`↔`sheet`, `keys`↔`key`, and make `Data` callable if `Data()` is the intended API.

---

## 17. Quick reference

**Install:** ZIP with `manifest.json` (root) → upload → `/plg~<ID>/…`.

**Manifest keys:** `app_name`, `entry`, `icon`, `description`, `version`, `name`, `permissions.StartUp`, plus any custom keys.

**Globals (after `"Data" in window`):**

| Global | One-liner |
| --- | --- |
| `context` | canvas `window` |
| `contextDocument` | canvas `document` |
| `env` | `{ targetElement, targetRule (declaration proxy), cssRules (descriptors), event (string) }` — read fresh, may be `undefined` |
| `styleSheet` | live canvas `CSSStyleSheet` |
| `Data` | `set` (Promise), `get`, `has`, `remove`, `keys`, `Data()`→proxy |
| `onChange(fn)` | subscribe; no unsubscribe; sync; wrap in `try/catch` |
| `manifest` | frozen manifest (async, entry must be at root) |
| `cssomOf(el)` | matching-rule descriptors |
| `apis` | bundle of the above (fresh object each read) |

**Remember:** `has()` before `get()` · relative URLs · `rule.prop = value` (not `rule.style`) · filter `onChange` by `type` · re-query after undo/redo.

---

> **Picasso provides the environment. Plugins provide the functionality.**
