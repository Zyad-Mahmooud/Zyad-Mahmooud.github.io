
/*
 * Picasso - String Based History
 *
 * History entries contain serialized HTML and CSS strings only.
 * No DOM snapshots, cloned nodes, CSSRule references, or retained elements.
 */
(function (window) {
  "use strict";

  var DEFAULT_LIMIT = Infinity;
  var DEFAULT_DELAY = 0;

  var History = {
    Stack: [
      {
        html: "",
        css: "",
        method: "unknown"
      }
      ],
    index: -1,

    limit: DEFAULT_LIMIT,
    delay: DEFAULT_DELAY,

    _timer: null,
    _restoreTimer: null,

    _applying: false,
    _restoring: false,

    _pending: false,
    _pendingMethod: "unknown",
    _beforeState: null,

    _listeners: [],
    _initialized: false,

    get current() {
      return this.Stack[this.index] || null;
    },

    _getApp: function () {
      return window.Entrypoint ||
        (window.parent && window.parent.Entrypoint) ||
        null;
    },

    _entry: function (method) {
      var app = this._getApp();

      if (!app ||
          typeof app.exportHTML !== "function" ||
          typeof app.exportCSS !== "function") {
        return null;
      }

      try {
        return {
          html: String(app.exportHTML()),
          css: String(app.exportCSS()),
          method: method || "unknown",
          time: Date.now()
        };
      } catch (error) {
        console.error("[Picasso History] Snapshot failed:", error);
        return null;
      }
    },

    _same: function (a, b) {
      return !!a && !!b &&
        a.html === b.html &&
        a.css === b.css;
    },

    _clearTimer: function () {
      if (this._timer !== null) {
        clearTimeout(this._timer);
        this._timer = null;
      }
    },

    _clearRestoreTimer: function () {
      if (this._restoreTimer !== null) {
        clearTimeout(this._restoreTimer);
        this._restoreTimer = null;
      }
    },

    reset: function () {
      this._clearTimer();
      this._clearRestoreTimer();

      this._pending = false;
      this._pendingMethod = "init";
      this._beforeState = null;

      this._applying = false;
      this._restoring = false;

      var initial = this._entry("init");

      this.Stack = initial ? [initial] : [];
      this.index = initial ? 0 : -1;
      this._initialized = !!initial;

      return !!initial;
    },

    push: function (entry) {
      if (this._applying || this._restoring || !entry) {
        return false;
      }

      var current = this.Stack[this.index];

      if (this._same(current, entry)) {
        return false;
      }

      // A new edit after undo removes the redo branch.
      if (this.index < this.Stack.length - 1) {
        this.Stack.splice(this.index + 1);
      }

      this.Stack.push({
        html: String(entry.html),
        css: String(entry.css),
        method: entry.method || "unknown",
        time: entry.time || Date.now()
      });

      if (Number.isFinite(this.limit) &&
          this.limit > 0 &&
          this.Stack.length > this.limit) {
        var overflow = this.Stack.length - this.limit;
        this.Stack.splice(0, overflow);
      }

      this.index = this.Stack.length - 1;
      return true;
    },

    begin: function (method) {
      if (this._applying || this._restoring) return false;

      this._clearTimer();

      if (!this._pending) {
        this._beforeState = this._entry(method || "unknown");
        this._pending = true;
      }

      this._pendingMethod = method || "unknown";
      return true;
    },

    record: function (method) {
      if (this._applying || this._restoring) return false;

      if (!this._pending) {
        this._beforeState = this._entry(method || "unknown");
        this._pending = true;
      }

      this._pendingMethod = method || this._pendingMethod || "unknown";

      var self = this;

      this._clearTimer();

      this._timer = setTimeout(function () {
        self.flush();
      }, this.delay);

      return true;
    },

    commit: function (method) {
      if (this._applying || this._restoring) return false;

      this._clearTimer();

      var entry = this._entry(
        method || this._pendingMethod || "unknown"
      );

      var changed = this.push(entry);

      this._pending = false;
      this._pendingMethod = "unknown";
      this._beforeState = null;

      return changed;
    },

    flush: function () {
      if (this._applying || this._restoring) return false;

      if (!this._pending) {
        this._clearTimer();
        return false;
      }

      this._clearTimer();
      return this.commit(this._pendingMethod);
    },

    canUndo: function () {
      this.flush();
      return this.index > 0;
    },

    canRedo: function () {
      this.flush();

      return this.index >= 0 &&
        this.index < this.Stack.length - 1;
    },

    undo: function () {
      if (!this.canUndo()) return false;

      var previousIndex = this.index;
      this.index--;

      if (!this.apply()) {
        this.index = previousIndex;
        return false;
      }

      return true;
    },

    redo: function () {
      if (!this.canRedo()) return false;

      var previousIndex = this.index;
      this.index++;

      if (!this.apply()) {
        this.index = previousIndex;
        return false;
      }

      return true;
    },

    apply: function () {
      var entry = this.Stack[this.index];
      if (!entry) return false;

      var app = this._getApp();
      if (!app) return false;

      if (typeof app.importCSS !== "function" ||
          typeof app.importHTML !== "function") {
        console.error(
          "[Picasso History] Entrypoint importCSS/importHTML unavailable."
        );
        return false;
      }

      this._clearTimer();
      this._clearRestoreTimer();

      this._pending = false;
      this._pendingMethod = "unknown";
      this._beforeState = null;

      this._applying = true;
      this._restoring = true;

      var restored = false;

      try {
        // Keep the established Picasso import order.
        app.importCSS(entry.css);
        app.importHTML(entry.html);

        restored = true;
      } catch (error) {
        console.error("[Picasso History] Restore failed:", error);
      } finally {
        this._applying = false;

        var self = this;

        // MutationObserver callbacks run before this timer task.
        this._restoreTimer = setTimeout(function () {
          self._restoring = false;
          self._restoreTimer = null;
        }, 0);
      }

      return restored;
    },

    clear: function () {
      this._clearTimer();
      this._clearRestoreTimer();

      this.Stack = [];
      this.index = -1;

      this._pending = false;
      this._pendingMethod = "unknown";
      this._beforeState = null;

      this._applying = false;
      this._restoring = false;
      this._initialized = false;
    },

    _onChange: function (change) {
      if (!change || this._applying || this._restoring) return;

      var trigger = String(change.trigger || "");

      var method =
        change.method ||
        change.prop ||
        change.property ||
        "unknown";

      if (trigger === "beforeChange") {
        this.begin(method);
        return;
      }

      if (trigger === "whileChange") {
        this.record(method);
        return;
      }

      if (trigger === "afterChange") {
        this.commit(method);
        return;
      }

      if (change.type === "DOM" ||
          change.type === "CSSOM") {
        this.record(method);
      }
    },

    _bind: function () {
      if (this._listeners.length) return;

      var register =
        window.onChange ||
        (window.parent && window.parent.onChange);

      if (typeof register !== "function") {
        console.warn("[Picasso History] onChange is not available yet.");
        return;
      }

      var self = this;

      var listener = function (change) {
        self._onChange(change);
      };

      register(listener);
      this._listeners.push(listener);
    }
  };

  // Public API.
  window.Picasso = window.Picasso || {};
  window.Picasso.history = History;

  // Expose the same instance to the parent when loaded in the canvas iframe.
  if (window.parent && window.parent !== window) {
    window.parent.Picasso = window.parent.Picasso || {};
    window.parent.Picasso.history = History;
  }

  function initialize() {
    if (History._initialized) {
      History._bind();
      return;
    }

    History.reset();
    History._bind();
  }

  window.addEventListener("canvas:ready", initialize);

  // Support loading after canvas:ready has already fired.
  if (History._getApp()) {
    initialize();
  }

})(window);
