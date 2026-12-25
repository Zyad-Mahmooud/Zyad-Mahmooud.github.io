/*
 * Picasso History — command-pattern based undo/redo.
 *
 * Every user-visible mutation emitted by the Picasso event bus (onChange) is
 * compiled into a declarative command that stores only what is needed to
 * reverse/redo it. Commands keep live DOM / CSSOM references (the session is
 * the source of truth), and full document swaps (importDocument) are stored
 * as one atomic command holding the old + new <html> roots and CSSStyleSheet
 * instances.
 *
 * Pipeline: onChange -> filter -> compile -> burst (microtask) -> collapse ->
 *           merge with stack top (gestures / typing window / swap chains) -> commit
 */
(function () {
  "use strict";

  var MERGE_WINDOW = 500;
  var SWAP_MERGE_WINDOW = 800;
  var GESTURE_IDLE = 2000;
  var GROUP_SAFETY_MS = 2500;
  var DEFAULT_LIMIT = 200;

  var undoStack = [];
  var redoStack = [];
  var queue = [];
  var flushScheduled = false;
  var groupTimer = null;
  var applying = false;
  var recording = true;
  var observed = false;
  var booted = false;
  var shortcutsEnabled = true;
  var limitValue = DEFAULT_LIMIT;

  var staged = emptyStaged();
  var state = { sheet: undefined, root: undefined };
  var dirtySheets = [];
  var objIds = new WeakMap();
  var nextObjId = 1;
  var sheetSnapshots = new WeakMap();

  function emptyStaged() {
    return { sheetSwap: null, rootReplace: null, documentSwap: null, firstOldSheet: null };
  }

  function now() {
    return Date.now();
  }

  function idOf(obj) {
    if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return 0;
    var id = objIds.get(obj);
    if (!id) {
      id = nextObjId++;
      objIds.set(obj, id);
    }
    return id;
  }

  function normText(value) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  }

  function arrayFrom(list) {
    try {
      return Array.prototype.slice.call(list || []);
    } catch (e) {
      return [];
    }
  }

  function getCanvas() {
    try {
      if (window.Entrypoint && window.Entrypoint.document) return window.Entrypoint;
      var frame = document.querySelector("#Preview");
      var win = frame && frame.contentWindow;
      if (win && win.document) return win;
    } catch (e) {}
    return null;
  }

  function toCssProp(prop) {
    var p = String(prop == null ? "" : prop);
    if (p.indexOf("--") === 0) return p;
    if (p.indexOf("-") !== -1) return p.toLowerCase();
    return p.replace(/[A-Z]/g, function (m) {
      return "-" + m.toLowerCase();
    });
  }

  function baseCommand(kind, fields) {
    var cmd = {
      kind: kind,
      label: kind,
      key: null,
      mergeWindow: 0,
      trigger: null,
      time: now(),
      open: false,
      closedByGesture: false,
      sheets: []
    };
    if (fields) {
      for (var k in fields) {
        if (Object.prototype.hasOwnProperty.call(fields, k)) cmd[k] = fields[k];
      }
    }
    return cmd;
  }

  // ---------------------------------------------------------------------------
  // Canvas / sheet helpers
  // ---------------------------------------------------------------------------

  function isSheet(node) {
    var c = getCanvas();
    try {
      return !!(node && c && c.CSSStyleSheet && node instanceof c.CSSStyleSheet);
    } catch (e) {
      return false;
    }
  }

  function sheetOfRule(rule) {
    try {
      return (rule && rule.parentStyleSheet) || null;
    } catch (e) {
      return null;
    }
  }

  function isLiveSheet(sheet) {
    if (!sheet) return false;
    var c = getCanvas();
    if (!c || !c.document) return false;
    try {
      if (c.sheetX === sheet || c.CSSInsertEngine === sheet) return true;
      if (arrayFrom(c.document.adoptedStyleSheets).indexOf(sheet) !== -1) return true;
      if (arrayFrom(c.document.styleSheets).indexOf(sheet) !== -1) return true;
    } catch (e) {}
    return false;
  }

  function adoptSheet(sheet) {
    var c = getCanvas();
    if (!c || !c.document || !sheet) return;
    var doc = c.document;
    try {
      var kept = arrayFrom(doc.adoptedStyleSheets).filter(function (s) {
        return !s.byPicasso && s !== sheet;
      });
      kept.push(sheet);
      doc.adoptedStyleSheets = kept;
    } catch (e) {
      try {
        doc.adoptedStyleSheets = [sheet];
      } catch (e2) {}
    }
    try {
      c.sheetX = sheet;
    } catch (e) {}
    try {
      c.CSSInsertEngine = sheet;
    } catch (e) {}
    try {
      if (Array.isArray(c.CSSEngine)) {
        var arr = c.CSSEngine.filter(function (s) {
          return s === sheet || !s.byPicasso;
        });
        if (arr.indexOf(sheet) === -1) arr.push(sheet);
        c.CSSEngine = arr;
      }
    } catch (e) {}
  }

  function captureSheetText(sheet) {
    if (!sheet) return null;
    var c = getCanvas();
    try {
      if (c && c.Paint && typeof c.Paint.exportSheet === "function") {
        var txt = c.Paint.exportSheet(sheet);
        if (typeof txt === "string") return txt;
      }
    } catch (e) {}
    try {
      return arrayFrom(sheet.cssRules)
        .map(function (r) {
          return r.cssText;
        })
        .join("\n");
    } catch (e2) {
      return null;
    }
  }

  function snapshotSheet(sheet) {
    if (!sheet) return;
    var txt = captureSheetText(sheet);
    if (txt != null) sheetSnapshots.set(sheet, txt);
  }

  function dirty(sheet) {
    if (sheet && dirtySheets.indexOf(sheet) === -1) dirtySheets.push(sheet);
  }

  function refreshDirty() {
    while (dirtySheets.length) snapshotSheet(dirtySheets.shift());
  }

  function replaceSheetText(sheet, text) {
    if (!sheet || text == null) return;
    var c = getCanvas();
    try {
      if (c && c.Paint && typeof c.Paint.updateSheet === "function") {
        c.Paint.updateSheet(sheet, text);
        return;
      }
    } catch (e) {
      console.warn("[Picasso History] Paint.updateSheet failed", e);
    }
    try {
      sheet.replaceSync(text);
    } catch (e2) {
      console.warn("[Picasso History] sheet replaceSync failed", e2);
    }
  }

  // ---------------------------------------------------------------------------
  // Rule locators (rule objects can be re-created by deleteRule/insertRule)
  // ---------------------------------------------------------------------------

  function describeParent(rule) {
    var ctor = (rule && rule.constructor && rule.constructor.name) || "rule";
    if (rule && rule.conditionText != null) return { k: ctor, c: String(rule.conditionText) };
    if (rule && rule.name != null) return { k: ctor, c: String(rule.name) };
    return { k: ctor, c: normText(rule && rule.cssText ? rule.cssText.slice(0, 80) : "") };
  }

  function parentMatches(rule, desc) {
    var d = describeParent(rule);
    return d.k === desc.k && d.c === desc.c;
  }

  function makeRuleLoc(rule) {
    if (!rule || typeof rule !== "object") return null;
    var chain = [];
    var r = rule;
    var guard = 0;
    while (r && r.parentRule && guard++ < 25) {
      chain.unshift(describeParent(r.parentRule));
      r = r.parentRule;
    }
    return {
      sheet: sheetOfRule(rule),
      selectorText: rule.selectorText != null ? String(rule.selectorText) : null,
      chain: chain,
      ref: rule
    };
  }

  function searchRules(rules, chain, depth, selectorText) {
    if (!rules) return null;
    var list = arrayFrom(rules);
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (depth < chain.length) {
        if (parentMatches(r, chain[depth]) && r.cssRules) {
          var found = searchRules(r.cssRules, chain, depth + 1, selectorText);
          if (found) return found;
        }
      } else if (r.selectorText === selectorText) {
        return r;
      }
    }
    return null;
  }

  function resolveRuleLoc(loc) {
    if (!loc) return null;
    var sheet = loc.sheet;
    if (loc.ref && sheet) {
      try {
        if (loc.ref.parentStyleSheet === sheet) {
          var container = loc.ref.parentRule ? loc.ref.parentRule.cssRules : sheet.cssRules;
          if (container && Array.prototype.indexOf.call(container, loc.ref) !== -1) return loc.ref;
        }
      } catch (e) {}
    }
    if (sheet && sheet.cssRules && loc.selectorText) {
      var found = searchRules(sheet.cssRules, loc.chain || [], 0, loc.selectorText);
      if (found) return found;
    }
    return null;
  }

  function makeContainerLoc(container) {
    if (isSheet(container)) return { kind: "sheet", sheet: container, ruleLoc: null };
    return { kind: "rule", sheet: sheetOfRule(container), ruleLoc: makeRuleLoc(container) };
  }

  function resolveContainerLoc(cloc) {
    if (!cloc) return null;
    if (cloc.kind === "sheet") return cloc.sheet;
    return resolveRuleLoc(cloc.ruleLoc);
  }

  function containerRules(container) {
    try {
      return container && container.cssRules ? arrayFrom(container.cssRules) : null;
    } catch (e) {
      return null;
    }
  }

  function insertRuleAt(cloc, text, index) {
    var container = resolveContainerLoc(cloc);
    if (!container) return false;
    var rules = containerRules(container);
    if (!rules) return false;
    var idx = Math.max(0, Math.min(index == null ? rules.length : index, rules.length));
    try {
      container.insertRule(text, idx);
      return true;
    } catch (e) {
      try {
        container.insertRule(text, rules.length);
        return true;
      } catch (e2) {
        console.warn("[Picasso History] insertRule failed", e2);
        return false;
      }
    }
  }

  function deleteRuleAt(cloc, index, text) {
    var container = resolveContainerLoc(cloc);
    if (!container) return false;
    var rules = containerRules(container);
    if (!rules || !rules.length) return false;
    var want = normText(text);
    var idx = -1;
    if (typeof index === "number" && rules[index] && normText(rules[index].cssText) === want) idx = index;
    if (idx === -1) {
      for (var i = 0; i < rules.length; i++) {
        if (normText(rules[i].cssText) === want) {
          idx = i;
          break;
        }
      }
    }
    if (idx === -1) return false;
    try {
      container.deleteRule(idx);
      return true;
    } catch (e) {
      console.warn("[Picasso History] deleteRule failed", e);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Event filtering
  // ---------------------------------------------------------------------------

  var NOISE_SELECTOR = "*[data-function], #picasso-context-styles";

  var DOM_METHODS = {
    appendChild: 1,
    insertBefore: 1,
    append: 1,
    prepend: 1,
    before: 1,
    after: 1,
    replaceWith: 1,
    remove: 1,
    removeChild: 1,
    replaceChild: 1,
    insertAdjacentElement: 1,
    insertAdjacentHTML: 1,
    insertAdjacentText: 1,
    setAttribute: 1,
    removeAttribute: 1,
    setAttributeNode: 1,
    removeAttributeNode: 1,
    toggleAttribute: 1,
    textContent: 1,
    innerHTML: 1,
    outerHTML: 1
  };

  function isNoiseNode(node) {
    if (!node) return false;
    try {
      if (node.nodeType === 1) {
        if (typeof node.matches === "function" && node.matches(NOISE_SELECTOR)) return true;
        if (typeof node.closest === "function" && node.closest(NOISE_SELECTOR)) return true;
      } else if (node.nodeType === 3 && node.parentElement) {
        if (typeof node.parentElement.closest === "function" && node.parentElement.closest(NOISE_SELECTOR)) return true;
      }
    } catch (e) {}
    return false;
  }

  function isAttached(node) {
    if (!node) return false;
    try {
      var c = getCanvas();
      var doc = c && c.document;
      if (!doc) return true;
      // `isConnected` is also true inside inert DOMParser documents, so check
      // membership against the live canvas document instead.
      if (node.nodeType === 9) return node === doc;
      return doc.contains(node);
    } catch (e) {
      return true;
    }
  }

  function shouldTrack(ev) {
    if (!ev || typeof ev !== "object") return false;
    var type = ev.type;
    if (type !== "DOM" && type !== "CSSOM" && type !== "Document") return false;
    if (Array.isArray(ev.args) && ev.args.indexOf("Picasso-Targeting-highlight") !== -1) return false;

    if (type === "Document") return ev.trigger === "swap";

    if (type === "DOM") {
      if (ev.trigger === "clone" || ev.method === "cloneNode") return false;
      if (ev.trigger === "addNode") return false; // mirror of the real ADD event
      if (ev.trigger === "swapDocument") return false;
      if (!ev.method && ev.trigger !== "property") return false; // manual/legacy notifications
      if (ev.method && DOM_METHODS[ev.method] !== 1 && ev.method.indexOf("classList.") !== 0) return false;
      if (isNoiseNode(ev.target) || isNoiseNode(ev.node) || isNoiseNode(ev.source)) return false;
      return true;
    }

    if (isNoiseNode(ev.target)) return false;
    return true;
  }

  // ---------------------------------------------------------------------------
  // DOM commands
  // ---------------------------------------------------------------------------

  function validNodeList(list) {
    if (!list || !list.length) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var n = list[i];
      if (!n || typeof n !== "object" || !n.nodeType) return null;
      out.push(n);
    }
    return out;
  }

  function removeAttached(nodes) {
    for (var i = nodes.length - 1; i >= 0; i--) {
      var n = nodes[i];
      if (n && n.parentNode) n.parentNode.removeChild(n);
    }
  }

  function undoAdd(parent, nodes, index) {
    var attached = 0;
    var i;
    for (i = 0; i < nodes.length; i++) if (nodes[i] && nodes[i].parentNode) attached++;
    if (attached === nodes.length) {
      removeAttached(nodes);
      return;
    }
    if (attached === 0 && parent && index >= 0) {
      // The added nodes were silently replaced (e.g. the addNode smart-sync
      // swaps the node for a styled clone without emitting an event), so fall
      // back to removing whatever sits at the recorded position.
      for (i = 0; i < nodes.length; i++) {
        var cand = parent.childNodes[index];
        if (!cand) break;
        if (nodes[i]) {
          if (cand.nodeType !== nodes[i].nodeType) break;
          if (nodes[i].nodeType === 1 && cand.localName !== nodes[i].localName) break;
        }
        if (isNoiseNode(cand)) break;
        parent.removeChild(cand);
      }
      return;
    }
    removeAttached(nodes);
  }

  function findAdjacentTextNode(parent, position, text) {
    var node = null;
    if (position === "beforebegin") node = parent.previousSibling;
    else if (position === "afterbegin") node = parent.firstChild;
    else if (position === "beforeend") node = parent.lastChild;
    else if (position === "afterend") node = parent.nextSibling;
    if (node && node.nodeType === 3 && node.data === String(text == null ? "" : text)) return node;
    return null;
  }

  function insertAdjacentNode(parent, position, node) {
    if (!parent || !node) return;
    if (position === "beforebegin") {
      if (parent.parentNode) parent.parentNode.insertBefore(node, parent);
    } else if (position === "afterbegin") {
      parent.insertBefore(node, parent.firstChild);
    } else if (position === "beforeend") {
      parent.appendChild(node);
    } else if (position === "afterend") {
      if (parent.parentNode) parent.parentNode.insertBefore(node, parent.nextSibling);
    }
  }

  function collectAdjacentNodes(parent, position, count) {
    var out = [];
    var n = null;
    var i;
    if (position === "beforebegin") {
      n = parent.previousSibling;
      for (i = 0; i < count; i++) {
        if (!n) return null;
        out.unshift(n);
        n = n.previousSibling;
      }
    } else if (position === "afterbegin") {
      n = parent.firstChild;
      for (i = 0; i < count; i++) {
        if (!n) return null;
        out.push(n);
        n = n.nextSibling;
      }
    } else if (position === "beforeend") {
      n = parent.lastChild;
      for (i = 0; i < count; i++) {
        if (!n) return null;
        out.unshift(n);
        n = n.previousSibling;
      }
    } else if (position === "afterend") {
      n = parent.nextSibling;
      for (i = 0; i < count; i++) {
        if (!n) return null;
        out.push(n);
        n = n.nextSibling;
      }
    } else {
      return null;
    }
    return out;
  }

  function countHTMLNodes(html) {
    try {
      var c = getCanvas();
      var doc = c && c.document;
      if (!doc) return null;
      var holder = doc.createElement("template");
      holder.innerHTML = String(html == null ? "" : html);
      return holder.content ? holder.content.childNodes.length : 0;
    } catch (e) {
      return null;
    }
  }

  function compileInsertAdjacentHTML(ev) {
    var parent = ev.parent || null;
    if (!parent || !isAttached(parent)) return null;
    var count = countHTMLNodes(ev.html);
    if (!count) return null;
    var nodes = collectAdjacentNodes(parent, ev.position, count);
    if (!nodes || nodes.length !== count) return null;
    var html = String(ev.html);
    var position = ev.position;
    return baseCommand("dom-add", {
      label: "insertAdjacentHTML",
      undo: function () {
        removeAttached(nodes);
      },
      redo: function () {
        if (!parent) return;
        try {
          parent.insertAdjacentHTML(position, html);
        } catch (e) {
          return;
        }
        var fresh = collectAdjacentNodes(parent, position, count);
        if (fresh && fresh.length === count) {
          nodes.length = 0;
          for (var i = 0; i < fresh.length; i++) nodes.push(fresh[i]);
        }
      }
    });
  }

  function compileDOMAdd(ev) {
    var method = ev.method;
    var target = ev.target || null;
    var parent = ev.parent || (target && target.parentNode) || null;
    var previousParent = ev.trigger === "move" ? ev.previousParent || null : null;
    var previousNextSibling = ev.previousNextSibling || null;

    if (method === "insertAdjacentElement") {
      var el = ev.node || null;
      var host = ev.parent || null;
      var pos = ev.position;
      if (!el || !el.nodeType || !host || !isAttached(host)) return null;
      return baseCommand("dom-add", {
        label: "insertAdjacentElement",
        undo: function () {
          if (el.parentNode) el.parentNode.removeChild(el);
        },
        redo: function () {
          try {
            host.insertAdjacentElement(pos, el);
          } catch (e) {}
        }
      });
    }

    if (method === "insertAdjacentText") {
      var hostT = ev.parent || null;
      if (!hostT || !isAttached(hostT)) return null;
      var textNode = findAdjacentTextNode(hostT, ev.position, ev.text);
      if (!textNode) return null;
      var posT = ev.position;
      return baseCommand("dom-add", {
        label: "insertAdjacentText",
        undo: function () {
          if (textNode.parentNode) textNode.parentNode.removeChild(textNode);
        },
        redo: function () {
          insertAdjacentNode(hostT, posT, textNode);
        }
      });
    }

    if (method === "insertAdjacentHTML") return compileInsertAdjacentHTML(ev);

    var nodes = validNodeList(ev.addedNodes);
    if (!nodes && ev.node && ev.node.nodeType && ev.node.nodeType !== 11) nodes = [ev.node];
    if (!nodes) return null;
    if (!parent || !isAttached(parent)) return null;

    var index = Array.prototype.indexOf.call(parent.childNodes, nodes[0]);
    var redoFn;
    var afterRef = null;
    var reference = ev.referenceNode || null;

    if (method === "appendChild" || method === "append") {
      redoFn = function () {
        for (var i = 0; i < nodes.length; i++) parent.appendChild(nodes[i]);
      };
    } else if (method === "prepend") {
      redoFn = function () {
        var ref = parent.firstChild;
        for (var i = 0; i < nodes.length; i++) parent.insertBefore(nodes[i], ref);
      };
    } else if (method === "insertBefore") {
      redoFn = function () {
        for (var i = 0; i < nodes.length; i++) {
          if (reference && reference.parentNode === parent) parent.insertBefore(nodes[i], reference);
          else parent.appendChild(nodes[i]);
        }
      };
    } else if (method === "before") {
      redoFn = function () {
        if (!target || !target.parentNode) return;
        for (var i = 0; i < nodes.length; i++) target.parentNode.insertBefore(nodes[i], target);
      };
    } else if (method === "after") {
      afterRef = nodes[nodes.length - 1].nextSibling || null;
      redoFn = function () {
        if (!target || !target.parentNode) return;
        var ref = afterRef && afterRef.parentNode === target.parentNode ? afterRef : null;
        for (var i = 0; i < nodes.length; i++) target.parentNode.insertBefore(nodes[i], ref);
      };
    } else {
      return null;
    }

    var undoFn;
    if (previousParent) {
      // A "move" must return to its original parent/position instead of being removed.
      undoFn = function () {
        var n = nodes[0];
        if (!n) return;
        if (previousNextSibling && previousNextSibling.parentNode === previousParent) {
          previousParent.insertBefore(n, previousNextSibling);
        } else {
          previousParent.appendChild(n);
        }
      };
    } else {
      undoFn = function () {
        undoAdd(parent, nodes, index);
      };
    }

    return baseCommand("dom-add", {
      label: method + (nodes[0].localName ? " " + nodes[0].localName : ""),
      undo: undoFn,
      redo: redoFn
    });
  }

  function compileDOMRemove(ev) {
    var node = ev.node || (ev.method === "remove" ? ev.target : null);
    if (!node || !node.nodeType) return null;
    var parent = ev.targetParent || ev.parent || null;
    if (!parent && ev.previousNextSibling) parent = ev.previousNextSibling.parentNode || null;
    if (!parent || !isAttached(parent)) return null;
    var prevNext = ev.previousNextSibling || null;
    var insertIndex = prevNext ? Array.prototype.indexOf.call(parent.childNodes, prevNext) : parent.childNodes.length;

    return baseCommand("dom-remove", {
      label: "remove " + (node.localName || "node"),
      undo: function () {
        if (node.parentNode) return;
        if (prevNext && prevNext.parentNode === parent) parent.insertBefore(node, prevNext);
        else parent.appendChild(node);
      },
      redo: function () {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
          return;
        }
        var cand = parent.childNodes[insertIndex];
        if (cand && cand.nodeType === node.nodeType && cand.localName === node.localName) parent.removeChild(cand);
      }
    });
  }

  function compileDOMReplace(ev) {
    var method = ev.method;

    if (method === "replaceWith") {
      var oldNode = ev.target || null;
      if (!oldNode || !oldNode.nodeType) return null;
      if (oldNode.localName === "html") {
        // Document root swap: completed by the matching Document/swap event.
        // Keep the first old root so chained swaps in one burst collapse into
        // one command (oldest state -> newest state).
        if (!staged.rootReplace) staged.rootReplace = { target: oldNode, newNodes: ev.newNodes || [] };
        return null;
      }
      var newNodes = validNodeList(ev.newNodes);
      if (!newNodes) return null;
      var prevNext = ev.previousNextSibling || null;
      var parent = newNodes[0].parentNode || (prevNext && prevNext.parentNode) || null;
      if (!parent || !isAttached(parent)) return null;

      return baseCommand("dom-replace", {
        label: "replaceWith",
        undo: function () {
          removeAttached(newNodes);
          if (prevNext && prevNext.parentNode === parent) parent.insertBefore(oldNode, prevNext);
          else parent.appendChild(oldNode);
        },
        redo: function () {
          if (oldNode.parentNode) oldNode.parentNode.removeChild(oldNode);
          var ref = prevNext && prevNext.parentNode === parent ? prevNext : null;
          for (var i = 0; i < newNodes.length; i++) parent.insertBefore(newNodes[i], ref);
        }
      });
    }

    if (method === "replaceChild") {
      var p = ev.parent || null;
      var n = ev.newNode || null;
      var o = ev.oldNode || null;
      if (!p || !n || !o || !isAttached(p)) return null;
      var prev = ev.previousNextSibling || null;

      return baseCommand("dom-replace", {
        label: "replaceChild",
        undo: function () {
          if (n.parentNode === p) p.replaceChild(o, n);
          else if (prev && prev.parentNode === p) p.insertBefore(o, prev);
          else p.appendChild(o);
        },
        redo: function () {
          if (o.parentNode === p) p.replaceChild(n, o);
          else if (prev && prev.parentNode === p) p.insertBefore(n, prev);
          else p.appendChild(n);
        }
      });
    }

    if (method === "outerHTML") {
      var el = ev.target || null;
      var par = ev.parent || null;
      if (!el || !el.nodeType || !par || !isAttached(par)) return null;
      var prevSib = ev.previousNextSibling || null;
      var html = ev.newValue == null ? "" : String(ev.newValue);
      var count = countHTMLNodes(html);
      if (count == null) return null;
      var parsed = [];
      if (count > 0) {
        if (prevSib) {
          var cur = prevSib.previousSibling;
          for (var i = 0; i < count; i++) {
            if (!cur) return null;
            parsed.unshift(cur);
            cur = cur.previousSibling;
          }
        } else {
          var len = par.childNodes.length;
          if (len < count) return null;
          for (var j = len - count; j < len; j++) parsed.push(par.childNodes[j]);
        }
      }

      return baseCommand("dom-replace", {
        label: "outerHTML",
        undo: function () {
          removeAttached(parsed);
          if (prevSib && prevSib.parentNode === par) par.insertBefore(el, prevSib);
          else par.appendChild(el);
        },
        redo: function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          var ref = prevSib && prevSib.parentNode === par ? prevSib : null;
          for (var k = 0; k < parsed.length; k++) par.insertBefore(parsed[k], ref);
        }
      });
    }

    return null;
  }

  function setClassAttr(el, value) {
    if (value === "") {
      el.removeAttribute("class");
    } else {
      el.setAttribute("class", value);
    }
  }

  function elementForTokenList(tokenList) {
    if (!tokenList) return null;
    var c = getCanvas();
    var doc = c && c.document;
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    var all = doc.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      try {
        if (all[i].classList === tokenList) return all[i];
      } catch (e) {}
    }
    return null;
  }

  function compileClass(ev) {
    // The DOMTokenList patch does not always expose the owner element.
    var target = ev.target && ev.target.nodeType === 1 ? ev.target : elementForTokenList(ev.tokenList);
    if (!target || target.nodeType !== 1 || isNoiseNode(target) || !isAttached(target)) return null;
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var newValue = ev.newValue == null ? "" : String(ev.newValue);
    if (oldValue === newValue) return null;
    return baseCommand("class", {
      label: ev.method || "classList",
      oldValue: oldValue,
      newValue: newValue,
      undo: function () {
        setClassAttr(target, oldValue);
      },
      redo: function () {
        setClassAttr(target, newValue);
      }
    });
  }

  function compileAttr(ev) {
    var target = ev.target || null;
    if (!target || target.nodeType !== 1 || !isAttached(target)) return null;
    var attr = ev.attrName || (ev.attrNode && ev.attrNode.name) || null;
    if (!attr) return null;
    var oldValue = null;
    var newValue = null;

    if (ev.method === "setAttribute") {
      oldValue = ev.oldValue == null ? null : String(ev.oldValue);
      newValue = ev.newValue == null ? null : String(ev.newValue);
    } else if (ev.method === "removeAttribute") {
      oldValue = ev.oldValue == null ? null : String(ev.oldValue);
      newValue = null;
    } else if (ev.method === "toggleAttribute") {
      oldValue = ev.oldValue == null ? null : String(ev.oldValue);
      newValue = target.hasAttribute(attr) ? String(target.getAttribute(attr) == null ? "" : target.getAttribute(attr)) : null;
    } else if (ev.method === "setAttributeNode") {
      oldValue = null;
      newValue = ev.attrNode && ev.attrNode.value != null ? String(ev.attrNode.value) : "";
    } else if (ev.method === "removeAttributeNode") {
      oldValue = ev.attrNode && ev.attrNode.value != null ? String(ev.attrNode.value) : "";
      newValue = null;
    } else {
      return null;
    }

    if (oldValue === newValue) return null;

    function setAttr(value) {
      if (value == null) target.removeAttribute(attr);
      else target.setAttribute(attr, value);
    }

    return baseCommand("attr", {
      label: ev.method + " " + attr,
      oldValue: oldValue,
      newValue: newValue,
      undo: function () {
        setAttr(oldValue);
      },
      redo: function () {
        setAttr(newValue);
      }
    });
  }

  function compileTextSetter(ev) {
    var target = ev.target || null;
    if (!target || target.nodeType !== 1 || !isAttached(target)) return null;
    var prop = ev.method;
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var newValue = ev.newValue == null ? "" : String(ev.newValue);
    if (oldValue === newValue) return null;
    return baseCommand(prop === "innerHTML" ? "html" : "text", {
      label: prop,
      key: prop + "|" + idOf(target),
      mergeWindow: MERGE_WINDOW,
      trigger: "property",
      oldValue: oldValue,
      newValue: newValue,
      undo: function () {
        target[prop] = this.oldValue;
      },
      redo: function () {
        target[prop] = this.newValue;
      },
      merge: function (next) {
        this.newValue = next.newValue;
        return true;
      },
      isNoop: function () {
        return this.oldValue === this.newValue;
      }
    });
  }

  function compileDOMProperty(ev) {
    var target = ev.target || null;
    var prop = ev.prop;
    if (!target || typeof prop !== "string" || !prop) return null;
    if (target.nodeType && !isAttached(target)) return null;
    var oldValue = ev.oldValue;
    var newValue = ev.value;
    if (Object.is(oldValue, newValue)) return null;
    return baseCommand("dom-prop", {
      label: "property " + prop,
      key: "domprop|" + idOf(target) + "|" + prop,
      mergeWindow: MERGE_WINDOW,
      trigger: "property",
      oldValue: oldValue,
      newValue: newValue,
      undo: function () {
        try {
          target[prop] = this.oldValue;
        } catch (e) {}
      },
      redo: function () {
        try {
          target[prop] = this.newValue;
        } catch (e) {}
      },
      merge: function (next) {
        this.newValue = next.newValue;
        return true;
      },
      isNoop: function () {
        return Object.is(this.oldValue, this.newValue);
      }
    });
  }

  function compileDOM(ev) {
    var method = ev.method;
    switch (method) {
      case "appendChild":
      case "insertBefore":
      case "append":
      case "prepend":
      case "before":
      case "after":
      case "insertAdjacentElement":
      case "insertAdjacentHTML":
      case "insertAdjacentText":
        return compileDOMAdd(ev);
      case "removeChild":
      case "remove":
        return compileDOMRemove(ev);
      case "replaceChild":
      case "replaceWith":
      case "outerHTML":
        return compileDOMReplace(ev);
      case "setAttribute":
      case "removeAttribute":
      case "setAttributeNode":
      case "removeAttributeNode":
      case "toggleAttribute":
        return compileAttr(ev);
      case "textContent":
      case "innerHTML":
        return compileTextSetter(ev);
      default:
        if (method && method.indexOf("classList.") === 0) return compileClass(ev);
        return null;
    }
  }

  // ---------------------------------------------------------------------------
  // CSSOM commands
  // ---------------------------------------------------------------------------

  function styleCommand(loc, prop, oldValue, oldPriority, newValue, newPriority, trigger) {
    var cmd = baseCommand("style", {
      label: "style " + prop,
      key: "style|" + idOf(loc.ref) + "|" + idOf(loc.sheet) + "|" + (loc.selectorText || "") + "|" + prop,
      mergeWindow: MERGE_WINDOW,
      trigger: trigger || "unknown",
      oldValue: oldValue,
      oldPriority: oldPriority,
      newValue: newValue,
      newPriority: newPriority,
      sheets: loc.sheet ? [loc.sheet] : [],
      loc: loc,
      cssProp: prop,
      apply: function (value, priority) {
        var rule = resolveRuleLoc(this.loc);
        if (!rule || !rule.style) return false;
        if (value === "" || value == null) rule.style.removeProperty(this.cssProp);
        else rule.style.setProperty(this.cssProp, String(value), priority || "");
        return true;
      },
      undo: function () {
        this.apply(this.oldValue, this.oldPriority);
      },
      redo: function () {
        this.apply(this.newValue, this.newPriority);
      },
      merge: function (next) {
        this.newValue = next.newValue;
        this.newPriority = next.newPriority;
        return true;
      },
      isNoop: function () {
        return String(this.oldValue) === String(this.newValue) && String(this.oldPriority) === String(this.newPriority);
      }
    });
    if (trigger === "beforeChange" || trigger === "whileChange") cmd.open = true;
    if (trigger === "afterChange") {
      cmd.open = false;
      cmd.closedByGesture = true;
    }
    return cmd;
  }

  function compileStyleMethod(ev) {
    var rule = ev.rule || (ev.targetStyle && ev.targetStyle.parentRule) || null;
    var sheet = ev.parentStyleSheet || sheetOfRule(rule);
    if (!rule || !sheet || !isLiveSheet(sheet)) return null;
    var loc = makeRuleLoc(rule);
    if (!loc) return null;
    var prop = String(ev.prop == null ? "" : ev.prop);
    prop = prop.indexOf("--") === 0 ? prop : prop.toLowerCase();
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var oldPriority = ev.oldPriority ? String(ev.oldPriority) : "";
    var rawNew = ev.Value != null ? ev.Value : ev.value;
    var newValue = rawNew == null ? "" : String(rawNew);
    var newPriority = ev.Priority ? String(ev.Priority) : "";
    if (oldValue === newValue && oldPriority === newPriority) return null;
    dirty(sheet);
    return styleCommand(loc, prop, oldValue, oldPriority, newValue, newPriority, ev.trigger === "style" ? "unknown" : ev.trigger || "unknown");
  }

  function compileStyleRemove(ev) {
    var decl = ev.targetStyle || null;
    var rule = ev.parentRule || ev.rule || (decl && decl.parentRule) || null;
    var sheet = ev.parentStyleSheet || sheetOfRule(rule);
    if (!rule || !sheet || !isLiveSheet(sheet)) return null;
    var loc = makeRuleLoc(rule);
    if (!loc) return null;
    var rawProp = ev.property != null ? ev.property : ev.prop;
    if (rawProp == null) return null;
    var prop = String(rawProp);
    prop = prop.indexOf("--") === 0 ? prop : prop.toLowerCase();
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var oldPriority = ev.oldPriority ? String(ev.oldPriority) : "";
    if (oldValue === "") return null;
    dirty(sheet);
    return styleCommand(loc, prop, oldValue, oldPriority, "", "", "unknown");
  }

  function compileCssText(ev) {
    var decl = ev.targetStyle || null;
    var rule = ev.parentRule || ev.rule || (decl && decl.parentRule) || null;
    var sheet = ev.parentStyleSheet || sheetOfRule(rule);
    if (!rule || !sheet || !isLiveSheet(sheet)) return null;
    var loc = makeRuleLoc(rule);
    if (!loc) return null;
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var newValue = ev.newValue == null ? "" : String(ev.newValue);
    if (oldValue === newValue) return null;
    dirty(sheet);
    return baseCommand("css-text", {
      label: "cssText",
      key: "csstext|" + idOf(rule) + "|" + idOf(sheet),
      mergeWindow: MERGE_WINDOW,
      trigger: ev.trigger === "style" ? "unknown" : ev.trigger || "unknown",
      oldValue: oldValue,
      newValue: newValue,
      sheets: [sheet],
      undo: function () {
        var r = resolveRuleLoc(loc);
        if (r && r.style) r.style.cssText = this.oldValue;
      },
      redo: function () {
        var r = resolveRuleLoc(loc);
        if (r && r.style) r.style.cssText = this.newValue;
      },
      merge: function (next) {
        this.newValue = next.newValue;
        return true;
      },
      isNoop: function () {
        return this.oldValue === this.newValue;
      }
    });
  }

  function compileProxyStyle(ev) {
    var rule = ev.rule || null;
    var sheet = sheetOfRule(rule);
    if (!rule || !sheet || !isLiveSheet(sheet)) return null;
    var loc = makeRuleLoc(rule);
    if (!loc) return null;
    var prop = toCssProp(ev.prop);
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var newValue = ev.value == null ? "" : String(ev.value);
    if (oldValue === newValue) return null;
    dirty(sheet);
    return styleCommand(loc, prop, oldValue, ev.oldPriority ? String(ev.oldPriority) : "", newValue, ev.Priority ? String(ev.Priority) : "", ev.trigger || "unknown");
  }

  function applyToRuleLocs(locs, prop, value) {
    for (var i = 0; i < locs.length; i++) {
      var rule = resolveRuleLoc(locs[i]);
      if (!rule || !rule.style) continue;
      if (value === "" || value == null) rule.style.removeProperty(prop);
      else rule.style.setProperty(prop, String(value), "");
    }
  }

  function compilePackageStyle(ev) {
    var targets = ev.targets || [];
    var prop = toCssProp(ev.prop);
    var oldValue = ev.oldValue == null ? "" : String(ev.oldValue);
    var newValue = ev.value == null ? "" : String(ev.value);
    var locs = [];
    var sheets = [];
    for (var i = 0; i < targets.length; i++) {
      var t = targets[i];
      if (!t) continue;
      var l = makeRuleLoc(t);
      if (l && l.sheet && isLiveSheet(l.sheet)) {
        locs.push(l);
        if (sheets.indexOf(l.sheet) === -1) sheets.push(l.sheet);
      }
    }
    if (!locs.length) return null;
    for (var s = 0; s < sheets.length; s++) dirty(sheets[s]);
    var refIds = locs
      .map(function (l) {
        return idOf(l.ref);
      })
      .join(",");
    return baseCommand("style-package", {
      label: "style " + prop + " (multi)",
      key: "package|" + refIds + "|" + prop,
      mergeWindow: MERGE_WINDOW,
      trigger: ev.trigger || "unknown",
      oldValue: oldValue,
      newValue: newValue,
      sheets: sheets,
      undo: function () {
        applyToRuleLocs(locs, prop, this.oldValue);
      },
      redo: function () {
        applyToRuleLocs(locs, prop, this.newValue);
      },
      merge: function (next) {
        this.newValue = next.newValue;
        return true;
      },
      isNoop: function () {
        return this.oldValue === this.newValue;
      }
    });
  }

  function compileInsertRule(ev) {
    var container = ev.targetSheet || null;
    if (!container) return null;
    var sheet = isSheet(container) ? container : sheetOfRule(container);
    if (!sheet || !isLiveSheet(sheet)) return null;
    var ruleText = ev.newRuleText != null ? String(ev.newRuleText) : ev.newRule ? ev.newRule.cssText : null;
    if (ruleText == null) return null;
    var index = typeof ev.index === "number" ? ev.index : Math.max(0, container.cssRules ? container.cssRules.length - 1 : 0);
    var cloc = makeContainerLoc(container);
    dirty(sheet);
    return baseCommand("insert-rule", {
      label: "insertRule",
      sheets: [sheet],
      undo: function () {
        deleteRuleAt(cloc, index, ruleText);
      },
      redo: function () {
        insertRuleAt(cloc, ruleText, index);
      }
    });
  }

  function compileDeleteRule(ev) {
    var container = ev.targetSheet || null;
    if (!container) return null;
    var sheet = isSheet(container) ? container : sheetOfRule(container);
    if (!sheet || !isLiveSheet(sheet)) return null;
    var ruleText = ev.deletedRuleText != null ? String(ev.deletedRuleText) : ev.deletedRule ? ev.deletedRule.cssText : null;
    if (ruleText == null) return null;
    var index = typeof ev.index === "number" ? ev.index : 0;
    var cloc = makeContainerLoc(container);
    dirty(sheet);
    return baseCommand("delete-rule", {
      label: "deleteRule",
      sheets: [sheet],
      undo: function () {
        insertRuleAt(cloc, ruleText, index);
      },
      redo: function () {
        deleteRuleAt(cloc, index, ruleText);
      }
    });
  }

  function compileSheetReplace(ev) {
    var sheet = ev.targetSheet || null;
    if (!sheet || !isLiveSheet(sheet)) return null;
    var newText = ev.text == null ? "" : String(ev.text);
    var oldText = sheetSnapshots.has(sheet) ? sheetSnapshots.get(sheet) : null;
    if (oldText == null) {
      console.warn("[Picasso History] replaceSync without a sheet snapshot; skipped");
      dirty(sheet);
      return null;
    }
    if (normText(oldText) === normText(newText)) {
      dirty(sheet);
      return null;
    }
    dirty(sheet);
    return baseCommand("sheet-text", {
      label: "sheet.replaceSync",
      key: "sheettext|" + idOf(sheet),
      mergeWindow: MERGE_WINDOW,
      trigger: ev.trigger || "unknown",
      oldValue: oldText,
      newValue: newText,
      sheets: [sheet],
      undo: function () {
        replaceSheetText(sheet, this.oldValue);
      },
      redo: function () {
        replaceSheetText(sheet, this.newValue);
      },
      merge: function (next) {
        this.newValue = next.newValue;
        return true;
      },
      isNoop: function () {
        return this.oldValue === this.newValue;
      }
    });
  }

  function compileCSSOM(ev) {
    if (ev.trigger === "sheetSwap") {
      staged.sheetSwap = ev;
      return null;
    }
    var method = ev.method;
    if (method === "replaceSync" || method === "replace" || ev.trigger === "replace") return compileSheetReplace(ev);
    if (method === "insertRule") return compileInsertRule(ev);
    if (method === "deleteRule") return compileDeleteRule(ev);
    if (method === "cssText") return compileCssText(ev);
    if (method === "setProperty" || (ev.trigger === "style" && ev.prop != null && ev.Value != null)) return compileStyleMethod(ev);
    if (method === "removeProperty" || ev.trigger === "style-del") return compileStyleRemove(ev);
    if (ev.isPackage && Array.isArray(ev.targets)) return compilePackageStyle(ev);
    if (ev.rule && ev.prop != null && !method) return compileProxyStyle(ev);
    return null;
  }

  function compileEvent(ev) {
    var cmd = null;
    if (ev.type === "DOM") {
      if (ev.trigger === "property") cmd = compileDOMProperty(ev);
      else cmd = compileDOM(ev);
    } else if (ev.type === "CSSOM") {
      cmd = compileCSSOM(ev);
    } else if (ev.type === "Document" && ev.trigger === "swap") {
      if (!staged.documentSwap) staged.firstOldSheet = ev.oldStyleSheet || null;
      staged.documentSwap = ev;
      return;
    }
    if (cmd) queue.push(cmd);
  }

  // ---------------------------------------------------------------------------
  // Swap commands
  // ---------------------------------------------------------------------------

  function applyDocumentState(root, sheet) {
    var c = getCanvas();
    if (!c || !c.document) return;
    var doc = c.document;
    if (sheet) adoptSheet(sheet);
    if (root && doc.documentElement !== root) {
      try {
        doc.documentElement.replaceWith(root);
      } catch (e) {
        try {
          doc.replaceChild(root, doc.documentElement);
        } catch (e2) {
          console.warn("[Picasso History] failed to restore document root", e2);
        }
      }
    }
    try {
      if (typeof c.initContextMenu === "function") c.initContextMenu();
    } catch (e) {}
    if (sheet) snapshotSheet(sheet);
  }

  function makeSwapCommand(oldRoot, newRoot, oldSheet, newSheet) {
    return baseCommand("domSwap", {
      label: "document swap",
      oldRoot: oldRoot,
      newRoot: newRoot,
      oldSheet: oldSheet,
      newSheet: newSheet,
      undo: function () {
        applyDocumentState(this.oldRoot, this.oldSheet);
      },
      redo: function () {
        applyDocumentState(this.newRoot, this.newSheet);
      }
    });
  }

  function makeSheetSwapCommand(oldSheet, newSheet) {
    return baseCommand("sheetSwap", {
      label: "sheet swap",
      oldSheet: oldSheet,
      newSheet: newSheet,
      sheets: [oldSheet, newSheet],
      undo: function () {
        adoptSheet(this.oldSheet);
        snapshotSheet(this.oldSheet);
      },
      redo: function () {
        adoptSheet(this.newSheet);
        snapshotSheet(this.newSheet);
      }
    });
  }

  function buildAndCommitSwap(ds, rp, ss, firstOldSheet) {
    var c = getCanvas();
    var newRoot = ds.Document || (rp && rp.newNodes && rp.newNodes[0]) || null;
    var oldRoot = (rp && rp.target) || state.root || null;
    var newSheet = ds.styleSheet || (ss && ss.newSheet) || (c && c.sheetX) || null;
    var oldSheet = firstOldSheet || ds.oldStyleSheet || state.sheet || null;
    if (!newRoot || !oldRoot || oldRoot === newRoot) return;
    // Swaps always replace node / rule identities, so they are recorded even
    // when the serialized result is unchanged (e.g. opening the code editor):
    // older commands still point at the previous live root and sheet.
    if (newSheet) {
      dirty(newSheet);
      adoptSheet(newSheet);
    }
    commitCommand(makeSwapCommand(oldRoot, newRoot, oldSheet, newSheet));
  }

  function buildRootReplace(rp) {
    var newRoot = rp && rp.newNodes && rp.newNodes[0];
    var oldRoot = rp && rp.target;
    if (!newRoot || !oldRoot || newRoot === oldRoot) return null;
    if (newRoot.localName !== "html") return null;
    var sheet = state.sheet || null;
    return makeSwapCommand(oldRoot, newRoot, sheet, sheet);
  }

  function buildSheetSwap(ss) {
    var newSheet = ss && ss.newSheet ? ss.newSheet : null;
    var oldSheet = state.sheet || null;
    if (!newSheet || !oldSheet || newSheet === oldSheet) return null;
    dirty(newSheet);
    adoptSheet(newSheet);
    return makeSheetSwapCommand(oldSheet, newSheet);
  }

  // ---------------------------------------------------------------------------
  // Batching, merging and the stacks
  // ---------------------------------------------------------------------------

  function makeCompound(cmds) {
    var list = cmds.slice();
    return baseCommand("compound", {
      label: "compound(" + list.length + ")",
      children: list,
      sheets: collectSheets(list),
      undo: function () {
        for (var i = list.length - 1; i >= 0; i--) safeCall(list[i], "undo");
      },
      redo: function () {
        for (var i = 0; i < list.length; i++) safeCall(list[i], "redo");
      }
    });
  }

  function safeCall(cmd, method) {
    try {
      if (cmd && typeof cmd[method] === "function") cmd[method]();
    } catch (e) {
      console.error("[Picasso History] " + method + " failed for " + (cmd && cmd.label), e);
    }
  }

  function collectSheets(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var listSheets = (list[i] && list[i].sheets) || [];
      for (var j = 0; j < listSheets.length; j++) {
        if (listSheets[j] && out.indexOf(listSheets[j]) === -1) out.push(listSheets[j]);
      }
    }
    return out;
  }

  function collapseCommands(cmds) {
    var out = [];
    for (var i = 0; i < cmds.length; i++) {
      var cmd = cmds[i];
      if (!cmd) continue;
      var last = out.length ? out[out.length - 1] : null;
      var merged = tryMerge(last, cmd);
      if (merged === true) continue;
      if (merged === "noop") {
        out.pop();
        continue;
      }
      out.push(cmd);
    }
    return out;
  }

  function tryMerge(top, next) {
    if (!top || !next) return false;
    if (top.kind !== next.kind) return false;
    var t = now();

    if (next.kind === "domSwap") {
      if (next.oldRoot === top.newRoot && next.oldSheet === top.newSheet && t - top.time <= SWAP_MERGE_WINDOW) {
        top.newRoot = next.newRoot;
        top.newSheet = next.newSheet;
        top.time = t;
        dirty(next.newSheet);
        return true;
      }
      return false;
    }

    if (next.kind === "sheetSwap") {
      if (next.oldSheet === top.newSheet && t - top.time <= SWAP_MERGE_WINDOW) {
        top.newSheet = next.newSheet;
        if (top.sheets.indexOf(next.newSheet) === -1) top.sheets.push(next.newSheet);
        top.time = t;
        dirty(next.newSheet);
        return true;
      }
      return false;
    }

    if (!top.key || top.key !== next.key) return false;
    if (next.trigger === "beforeChange") return false;

    var canMerge = false;
    if (top.open) {
      if (t - top.time <= GESTURE_IDLE) canMerge = true;
      else {
        top.open = false;
        top.closedByGesture = true;
      }
    }
    if (!canMerge && !top.closedByGesture) {
      var win = top.mergeWindow || MERGE_WINDOW;
      if (next.mergeWindow === 0) return false;
      if (t - top.time <= win) canMerge = true;
    }
    if (!canMerge || typeof top.merge !== "function") return false;

    var ok = top.merge(next);
    if (!ok) return false;
    top.time = t;
    if (next.trigger === "beforeChange" || next.trigger === "whileChange") top.open = true;
    else if (next.trigger === "afterChange") {
      top.open = false;
      top.closedByGesture = true;
    }
    if (typeof top.isNoop === "function" && top.isNoop()) return "noop";
    return true;
  }

  function commitCommand(cmd) {
    if (!cmd) return false;
    if (!cmd.time) cmd.time = now();
    if (redoStack.length) redoStack.length = 0;

    var top = undoStack.length ? undoStack[undoStack.length - 1] : null;
    var merged = tryMerge(top, cmd);

    if (merged === "noop") {
      undoStack.pop();
      emit("cancel");
      return true;
    }
    if (merged === true) {
      emit("merge");
      return true;
    }

    undoStack.push(cmd);
    while (undoStack.length > limitValue) undoStack.shift();
    emit("push");
    return true;
  }

  function syncState() {
    var c = getCanvas();
    if (!c || !c.document) return;
    try {
      if (c.sheetX) state.sheet = c.sheetX;
    } catch (e) {}
    try {
      if (c.document.documentElement) state.root = c.document.documentElement;
    } catch (e) {}
    try {
      if (!c.Picasso && window.Picasso) c.Picasso = window.Picasso;
    } catch (e) {}
  }

  function initState() {
    var c = getCanvas();
    if (c) {
      try {
        if (c.sheetX) snapshotSheet(c.sheetX);
        if (c.CSSInsertEngine && c.CSSInsertEngine !== c.sheetX) snapshotSheet(c.CSSInsertEngine);
      } catch (e) {}
    }
    syncState();
    attachShortcuts();
  }

  function flushNow(force) {
    if (!recording && !force) {
      // Keep buffering while recording is switched off; the whole wrapped
      // operation is committed as one command once it turns back on.
      flushScheduled = false;
      scheduleGroupSafety();
      return;
    }
    flushScheduled = false;
    if (groupTimer) {
      clearTimeout(groupTimer);
      groupTimer = null;
    }
    var items = queue;
    queue = [];
    var ss = staged.sheetSwap;
    var rp = staged.rootReplace;
    var ds = staged.documentSwap;
    var firstOldSheet = staged.firstOldSheet;
    staged = emptyStaged();

    try {
      if (ds) {
        buildAndCommitSwap(ds, rp, ss, firstOldSheet);
        return;
      }
      var cmds = [];
      if (rp) {
        var rootCmd = buildRootReplace(rp);
        if (rootCmd) cmds.push(rootCmd);
      }
      for (var i = 0; i < items.length; i++) if (items[i]) cmds.push(items[i]);
      if (ss) {
        var sheetCmd = buildSheetSwap(ss);
        if (sheetCmd) cmds.push(sheetCmd);
      }
      if (!cmds.length) return;

      var collapsed = collapseCommands(cmds);
      if (!collapsed.length) return;
      commitCommand(collapsed.length === 1 ? collapsed[0] : makeCompound(collapsed));
    } catch (e) {
      console.error("[Picasso History] flush failed", e);
    } finally {
      refreshDirty();
      syncState();
    }
  }

  function hasPending() {
    return !!(queue.length || staged.documentSwap || staged.sheetSwap || staged.rootReplace);
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    Promise.resolve().then(function () {
      if (!flushScheduled) return;
      // The flag may have been switched off by a wrapper inside the same task
      // (e.g. importCSS -> initContextMenu); buffering defers the commit until
      // the whole operation is complete.
      flushNow(false);
    });
  }

  function scheduleGroupSafety() {
    if (groupTimer) return;
    groupTimer = setTimeout(function () {
      groupTimer = null;
      if (hasPending()) flushNow(true);
    }, GROUP_SAFETY_MS);
  }

  function setRecording(value) {
    if (value === recording) return;
    recording = value;
    if (recording) {
      if (groupTimer) {
        clearTimeout(groupTimer);
        groupTimer = null;
      }
      if (hasPending()) scheduleFlush();
    } else if (hasPending()) {
      scheduleGroupSafety();
    }
  }

  // ---------------------------------------------------------------------------
  // Public undo / redo API
  // ---------------------------------------------------------------------------

  function snapshotCommandSheets(cmd) {
    var list = (cmd && cmd.sheets) || [];
    for (var i = 0; i < list.length; i++) snapshotSheet(list[i]);
    if (cmd && cmd.kind === "domSwap" && cmd.newSheet) snapshotSheet(cmd.newSheet);
  }

  function runApply(fn) {
    applying = true;
    try {
      fn();
    } catch (e) {
      console.error("[Picasso History] apply failed", e);
    } finally {
      applying = false;
    }
    refreshDirty();
    syncState();
  }

  function undo() {
    if (applying) return false;
    var cmd = undoStack.pop();
    if (!cmd) return false;
    runApply(function () {
      if (typeof cmd.undo === "function") cmd.undo();
    });
    snapshotCommandSheets(cmd);
    redoStack.push(cmd);
    emit("undo");
    return true;
  }

  function redo() {
    if (applying) return false;
    var cmd = redoStack.pop();
    if (!cmd) return false;
    runApply(function () {
      if (typeof cmd.redo === "function") cmd.redo();
    });
    snapshotCommandSheets(cmd);
    undoStack.push(cmd);
    emit("redo");
    return true;
  }

  function clear() {
    undoStack.length = 0;
    redoStack.length = 0;
    emit("clear");
  }

  function execute(fn) {
    if (typeof fn !== "function") return undefined;
    var was = recording;
    if (was) setRecording(false);
    try {
      return fn();
    } finally {
      if (was) setRecording(true);
    }
  }

  function emit(reason) {
    try {
      window.dispatchEvent(
        new CustomEvent("picasso:history:change", {
          detail: {
            reason: reason,
            canUndo: undoStack.length > 0,
            canRedo: redoStack.length > 0,
            length: undoStack.length
          }
        })
      );
    } catch (e) {}
  }

  function handleEvent(ev) {
    if (applying || !booted) return;
    try {
      if (!shouldTrack(ev)) return;
      compileEvent(ev);
      if (recording) scheduleFlush();
      else scheduleGroupSafety();
    } catch (err) {
      console.error("[Picasso History] failed to process event", err, ev);
    }
  }

  // ---------------------------------------------------------------------------
  // Keyboard shortcuts + wiring
  // ---------------------------------------------------------------------------

  function onKeyDown(e) {
    if (!shortcutsEnabled) return;
    if (e.defaultPrevented) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    var key = String(e.key || "").toLowerCase();
    if (key === "z") {
      if (e.shiftKey) {
        if (redo()) {
          e.preventDefault();
          e.stopPropagation();
        }
      } else if (undo()) {
        e.preventDefault();
        e.stopPropagation();
      }
    } else if (key === "y") {
      if (redo()) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  }

  function attachShortcuts() {
    try {
      if (!window.__picassoHistoryKeys) {
        window.__picassoHistoryKeys = true;
        window.addEventListener("keydown", onKeyDown, true);
      }
    } catch (e) {}
    var c = getCanvas();
    if (c) {
      try {
        if (!c.__picassoHistoryKeys) {
          c.__picassoHistoryKeys = true;
          c.addEventListener("keydown", onKeyDown, true);
        }
      } catch (e) {}
    }
  }

  function observe() {
    if (observed) return true;
    if (typeof window.onChange !== "function") return false;
    observed = true;
    try {
      window.onChange(handleEvent);
    } catch (e) {
      observed = false;
      console.error("[Picasso History] unable to subscribe to onChange", e);
      return false;
    }
    initState();
    return true;
  }

  var history = {
    observe: observe,
    record: function (item) {
      if (!item || typeof item !== "object") return undefined;
      if (typeof item.undo === "function" || typeof item.redo === "function") commitCommand(item);
      return undefined;
    },
    undo: undo,
    redo: redo,
    canUndo: function () {
      return undoStack.length > 0;
    },
    canRedo: function () {
      return redoStack.length > 0;
    },
    clear: clear,
    execute: execute
  };

  Object.defineProperties(history, {
    shouldRecord: {
      enumerable: true,
      get: function () {
        return recording;
      },
      set: function (v) {
        setRecording(!!v);
      }
    },
    Stack: {
      enumerable: true,
      get: function () {
        return undoStack;
      }
    },
    redoStack: {
      enumerable: true,
      get: function () {
        return redoStack;
      }
    },
    index: {
      enumerable: true,
      get: function () {
        return undoStack.length - 1;
      }
    },
    current: {
      enumerable: true,
      get: function () {
        return undoStack.length ? undoStack[undoStack.length - 1] : null;
      }
    },
    limit: {
      enumerable: true,
      get: function () {
        return limitValue;
      },
      set: function (v) {
        var n = parseInt(v, 10);
        if (!isNaN(n) && n >= 1) {
          limitValue = n;
          while (undoStack.length > limitValue) undoStack.shift();
        }
      }
    },
    shortcuts: {
      enumerable: true,
      get: function () {
        return shortcutsEnabled;
      },
      set: function (v) {
        shortcutsEnabled = !!v;
      }
    },
    isApplying: {
      enumerable: true,
      get: function () {
        return applying;
      }
    },
    observed: {
      enumerable: true,
      get: function () {
        return observed;
      }
    }
  });

  var globalPicasso = (window.Picasso = window.Picasso || {});
  globalPicasso.history = history;

  // bitcode-core / picasso-ball still reach history through these names.
  try {
    window.History = history;
  } catch (e) {}
  if (typeof window.HistoryNode !== "function") {
    window.HistoryNode = function HistoryNode(payload) {
      return payload;
    };
  }

  window.addEventListener("picasso:ready", function () {
    observe();
  });
  document.addEventListener("picasso:ready", function () {
    observe();
  });
  window.addEventListener("canvas:ready", function () {
    initState();
  });
  window.addEventListener("load", function () {
    observe();
    initState();
  });

  function boot() {
    if (booted) return;
    // Startup rules / default styles are part of the initial document state,
    // not user edits, so drop anything captured before the app settled.
    queue = [];
    staged = emptyStaged();
    undoStack.length = 0;
    redoStack.length = 0;
    booted = true;
    initState();
    emit("boot");
  }

  function scheduleBoot() {
    if (booted) return;
    if (document.readyState === "complete") {
      setTimeout(boot, 150);
    } else {
      window.addEventListener("load", function () {
        setTimeout(boot, 150);
      });
    }
  }
  scheduleBoot();

  observe();
  if (!observed) {
    var attempts = 0;
    var timer = setInterval(function () {
      attempts++;
      if (observe() || attempts > 60) clearInterval(timer);
    }, 50);
  }
})();
