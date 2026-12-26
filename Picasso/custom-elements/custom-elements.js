
class HTMLAdvancedRangeInput extends HTMLElement {
  static get observedAttributes() {
    return ["min", "max", "step", "value", "unit"];
  }

  constructor() {
    super();
    this._ready = false;
    this._cleanup = [];
    this._defaultValue = null;
  }

  connectedCallback() {
    if (this._ready) return;
    this._ready = true;

    const attr = (n, d = "") => {
      const v = this.getAttribute(n);
      return v == null || v === "undefined" || v === "null" ? d : v;
    };

    const esc = s => String(s)
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;");

    const num = v => {
      const n = parseFloat(v);
      return Number.isFinite(n) ? n : 0;
    };

    const decimals = s => {
      const str = String(s);
      const parts = str.toLowerCase().split("e");
      const fraction = (parts[0].split(".")[1] || "").length;
      return Math.max(0, fraction - (Number(parts[1]) || 0));
    };

    const min = attr("min", "0");
    const max = attr("max", "100");
    const property = attr("prop");
    const text = attr("title");
    const oninputAttr = attr("oninput");
    const selectedUnit = attr("unit");
    const initialValue = attr("value", "");

    let stepAttr = attr("step");

    if (!stepAttr && num(max) - num(min) <= 2) {
      stepAttr = "0.01";
    }

    const rawTitle = text || property || "untitled";

    const groups = [
      ["Absolute Units", "px in cm mm pt pc"],
      ["Relative Font Units", "em rem ex rex ch rch cap rcap lh rlh ic ric"],
      ["Viewport Units", "vw vh svw svh lvw lvh dvw dvh vmin vmax vi vb"],
      ["Percentage & Grid", "% fr"],
      ["Angle Units", "deg grad rad turn"],
      ["Time Units", "s ms"],
      ["Frequency Units", "Hz kHz"],
      ["Resolution Units", "dpi dpcm dppx x"]
    ];

    const unitOptions = groups.map(([label, list]) =>
      `<optgroup label="${esc(label)}">
        ${list.split(" ").map(u => `<option value="${u}">${u}</option>`).join("")}
      </optgroup>`
    ).join("");

    const rangeContainer = document.createElement("div");
    rangeContainer.className = "range";

    rangeContainer.innerHTML = `
      <div class="range-head">
        <h4 class="range-title golden-text"
            title="Drag to scrub · Double-click to reset"></h4>

        <div class="range-readout">
          <input unit="${esc(selectedUnit)}"
            class="txy txy-value"
            prop="${esc(property)}"
            placeholder="value"
            type="text"
            spellcheck="false"
            autocomplete="off">
        </div>

        <button type="button" class="range-btn range-reset"
          aria-label="Reset value" title="Reset" disabled>
          <svg viewBox="0 0 16 16" width="14" height="14"
            fill="none" stroke="currentColor" stroke-width="1.5"
            stroke-linecap="round" stroke-linejoin="round">
            <path d="M2.5 8a5.5 5.5 0 1 0 1.8-4.07"/>
            <path d="M2.5 2.5v3h3"/>
          </svg>
        </button>

        <button type="button" class="range-btn range-toggle"
          aria-label="Range settings" aria-expanded="false" title="Settings">
          <svg viewBox="0 0 16 16" width="14" height="14"
            fill="none" stroke="currentColor" stroke-width="1.5"
            stroke-linecap="round">
            <path d="M2 4.5h6M12.5 4.5H14M2 11.5h1.5M7.5 11.5H14"/>
            <circle cx="10.2" cy="4.5" r="1.7"/>
            <circle cx="5.5" cy="11.5" r="1.7"/>
          </svg>
        </button>
      </div>

      <div class="range-track">
        <div class="range-ticks"></div>

        <input unit="${esc(selectedUnit)}"
          value="${esc(initialValue)}"
          prop="${esc(property)}"
          min="${esc(min)}"
          max="${esc(max)}"
          ${stepAttr ? `step="${esc(stepAttr)}"` : ""}
          type="range">

        <div class="range-tip"></div>
      </div>

      <div class="range-settings">
        <div class="range-settings-inner">
          <label class="range-field">
            <span>Step</span>
            <input unit="${esc(selectedUnit)}"
              class="txy-value step"
              placeholder="auto"
              type="number"
              value="${esc(stepAttr)}">
          </label>

          <label class="range-field">
            <span>Min</span>
            <input unit="${esc(selectedUnit)}"
              class="txy"
              placeholder="min"
              type="number"
              value="${esc(min)}">
          </label>

          <label class="range-field">
            <span>Max</span>
            <input unit="${esc(selectedUnit)}"
              class="txy"
              placeholder="max"
              type="number"
              value="${esc(max)}">
          </label>

          <label class="range-field">
            <span>Unit</span>
            <select unit="${esc(selectedUnit)}"
              prop="${esc(property)}" class="unit">
              <option value=""></option>
              ${unitOptions}
            </select>
          </label>

          <label class="range-field wide">
            <span>Custom</span>
            <input type="text" placeholder="custom"
              spellcheck="false" autocomplete="off">
          </label>
        </div>
      </div>
    `;

    this.appendChild(rangeContainer);

    const $ = selector => rangeContainer.querySelector(selector);

    const titleEl = $(".range-title");
    const rangeInput = $('input[type="range"]');
    const valueInput = $('input[placeholder="value"]');
    const unitSelect = $(".unit");
    const minInput = $('input[placeholder="min"]');
    const maxInput = $('input[placeholder="max"]');
    const custom = $('input[placeholder="custom"]');
    const step = $(".step");
    const trackEl = $(".range-track");
    const tip = $(".range-tip");
    const resetBtn = $(".range-reset");
    const toggleBtn = $(".range-toggle");

    titleEl.textContent = rawTitle;
    unitSelect.value = selectedUnit;

    this._defaultValue = rangeInput.value;

    let dirty = false;
    let endDrag = null;

    const listen = (el, event, fn) => {
      el.addEventListener(event, fn);
      this._cleanup.push(() => el.removeEventListener(event, fn));
    };

    const stepSize = () => {
      const s = parseFloat(rangeInput.step);
      return s > 0 ? s : 1;
    };

    const isAnyStep = () => rangeInput.step === "any";

    const precision = () => Math.min(8, Math.max(
      decimals(rangeInput.step),
      decimals(rangeInput.min),
      decimals(rangeInput.max)
    ));

    const paint = () => {
      const lo = num(rangeInput.min);
      const hi = num(rangeInput.max);
      const v = num(rangeInput.value);

      const f = hi > lo
        ? Math.min(1, Math.max(0, (v - lo) / (hi - lo)))
        : 0;

      const pos = x =>
        x <= 0 ? "0%" :
        x >= 1 ? "100%" :
        `calc(9px + (100% - 18px) * ${x})`;

      const origin = lo < 0 && hi > 0
        ? -lo / (hi - lo)
        : 0;

      const s = Math.min(origin, f);
      const e = Math.max(origin, f);

      rangeContainer.style.setProperty("--pf", f);
      rangeContainer.style.setProperty("--fs", origin === 0 ? "0%" : pos(s));
      rangeContainer.style.setProperty("--fe", pos(e));

      tip.textContent = rangeInput.value + unitSelect.value;

      resetBtn.disabled =
        !dirty || rangeInput.value === this._defaultValue;
    };

    const setValue = n => {
      const lo = num(rangeInput.min);
      const hi = num(rangeInput.max);

      let v = Math.min(hi, Math.max(lo, n));

      if (!isAnyStep()) {
        v = lo + Math.round((v - lo) / stepSize()) * stepSize();
      }

      v = Math.min(hi, Math.max(lo, v));

      rangeInput.value = v.toFixed(precision());

      return rangeInput.value;
    };

    // ---------- event bridge ----------

    const EV = v => {
      if (window.parent?.Objects) {
        window.parent.Objects.trigger = v.trigger;
      }

      this.setAttribute("range-value", v.value);
      this.setAttribute("data-value", v.value);
      this.setAttribute("unit", v.unit);
      this.setAttribute("trigger", v.trigger);

      this.value = v.value;
      this.unit = v.unit;
      this.trigger = v.trigger;

      const fn = oninputAttr.split("(")[0].trim();

      if (fn && typeof window[fn] === "function") {
        window[fn](v);
      }

      this.querySelectorAll(
        '[placeholder="value"], [placeholder="custom"]'
      ).forEach(el => {
        el.classList.toggle("is-unsupported", !v.supported);

        clearTimeout(el._flash);

        if (!v.supported) {
          el._flash = setTimeout(
            () => el.classList.remove("is-unsupported"),
            600
          );
        }
      });
    };

    const emit = (val, trigger) => {
      const propVal = rangeInput.getAttribute("prop");

      const supported = !propVal ||
        (CSS.supports(propVal, val));

      EV({
        value: val,
        prop: propVal,
        unit: unitSelect.value,
        supported,
        reference: rangeInput,
        trigger
      });

      valueInput.value = val;
      rangeContainer.value = val;

      paint();
    };

    const emitCurrent = trigger => {
      emit(rangeInput.value + unitSelect.value, trigger);
    };

    const nudge = (dir, mult = 1) => {
      setValue(
        num(rangeInput.value) + dir * stepSize() * mult
      );

      dirty = true;
      emitCurrent("whileChange");
      emitCurrent("afterChange");
    };

    const reset = () => {
      rangeInput.value = this._defaultValue;
      dirty = false;

      emitCurrent("whileChange");
      emitCurrent("afterChange");

      paint();
    };

    // ---------- custom input ----------

    listen(custom, "input", () => {
      const propVal = rangeInput.getAttribute("prop");

      EV({
        value: custom.value,
        prop: propVal,
        unit: unitSelect.value,
        supported: !propVal || CSS.supports(propVal, custom.value),
        reference: rangeInput,
        trigger: "whileChange"
      });

      valueInput.value = custom.value;
    });

    listen(custom, "change", () => {
      const propVal = rangeInput.getAttribute("prop");

      EV({
        value: custom.value,
        prop: propVal,
        unit: unitSelect.value,
        supported: !propVal || CSS.supports(propVal, custom.value),
        reference: rangeInput,
        trigger: "afterChange"
      });

      valueInput.value = custom.value;
    });

    // ---------- native slider ----------

    const stopDrag = () => {
      if (!endDrag) return;

      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);

      endDrag = null;
      rangeContainer.classList.remove("is-dragging");
    };

    listen(rangeInput, "pointerdown", () => {
      stopDrag();

      rangeContainer.classList.add("is-dragging");
      emitCurrent("beforeChange");

      endDrag = () => {
        stopDrag();
      };

      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);
    });

    listen(rangeInput, "input", () => {
      dirty = true;
      emitCurrent("whileChange");
    });

    listen(rangeInput, "change", () => {
      dirty = true;
      emitCurrent("afterChange");
    });

    listen(rangeInput, "dblclick", reset);

    listen(rangeInput, "keydown", e => {
      if (!e.shiftKey) return;

      const dir = {
        ArrowRight: 1,
        ArrowUp: 1,
        ArrowLeft: -1,
        ArrowDown: -1
      }[e.key];

      if (!dir) return;

      e.preventDefault();
      nudge(dir, 10);
    });

    // ---------- scrub by dragging label ----------

    listen(titleEl, "pointerdown", e => {
      if (e.button !== 0) return;

      e.preventDefault();

      titleEl.setPointerCapture(e.pointerId);

      const startX = e.clientX;
      const startV = num(rangeInput.value);
      const span = num(rangeInput.max) - num(rangeInput.min);
      const width = trackEl.getBoundingClientRect().width || 200;

      rangeContainer.classList.add("is-dragging");
      emitCurrent("beforeChange");

      const move = ev => {
        const k = ev.shiftKey ? 0.1 : ev.altKey ? 5 : 1;

        setValue(
          startV + ((ev.clientX - startX) * span / width) * k
        );

        dirty = true;
        emitCurrent("whileChange");
      };

      const up = () => {
        titleEl.removeEventListener("pointermove", move);
        titleEl.removeEventListener("pointerup", up);
        titleEl.removeEventListener("pointercancel", up);

        rangeContainer.classList.remove("is-dragging");
        emitCurrent("afterChange");
      };

      titleEl.addEventListener("pointermove", move);
      titleEl.addEventListener("pointerup", up);
      titleEl.addEventListener("pointercancel", up);
    });

    listen(titleEl, "dblclick", reset);

    // ---------- editable readout ----------

    const parseValue = value => {
      return value.trim().match(
        /^(-?\d*\.?\d+(?:e[+-]?\d+)?)\s*([a-z%]*)$/i
      );
    };

    listen(valueInput, "focus", () => {
      valueInput.select();
    });

    listen(valueInput, "keydown", e => {
      const dir = {
        ArrowUp: 1,
        ArrowDown: -1
      }[e.key];

      if (!dir) return;

      e.preventDefault();

      nudge(dir, e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
      valueInput.select();
    });

    listen(valueInput, "input", () => {
      const m = parseValue(valueInput.value);
      if (!m) return;

      if (m[2] && [...unitSelect.options].some(o => o.value === m[2])) {
        unitSelect.value = m[2];
      }

      setValue(parseFloat(m[1]));
      dirty = true;
      emitCurrent("whileChange");
    });

    listen(valueInput, "change", () => {
      const m = parseValue(valueInput.value);

      if (!m) {
        valueInput.value = rangeInput.value + unitSelect.value;
        return;
      }

      if (m[2] && [...unitSelect.options].some(o => o.value === m[2])) {
        unitSelect.value = m[2];
      }

      setValue(parseFloat(m[1]));
      dirty = true;
      emitCurrent("afterChange");
    });

    // ---------- unit ----------

    listen(unitSelect, "change", () => {
      this.setAttribute("unit", unitSelect.value);

      if (window.Iv !== undefined) {
        window.Iv = rangeInput.value + unitSelect.value;
      }

      dirty = true;
      emitCurrent("afterChange");
    });

    // ---------- settings ----------

    listen(step, "input", () => {
      const s = parseFloat(step.value);

      if (s > 0) {
        rangeInput.setAttribute("step", step.value);
      } else {
        rangeInput.removeAttribute("step");
      }

      paint();
    });

    listen(minInput, "input", e => {
      rangeInput.min = e.target.value;

      setValue(num(rangeInput.value));
      paint();
    });

    listen(maxInput, "input", e => {
      rangeInput.max = e.target.value;

      setValue(num(rangeInput.value));
      paint();
    });

    listen(resetBtn, "click", reset);

    listen(toggleBtn, "click", () => {
      const open = rangeContainer.classList.toggle("is-open");
      toggleBtn.setAttribute("aria-expanded", String(open));
    });

    // ---------- external sync ----------

    this._sync = (name, val) => {
      if (name === "min") {
        rangeInput.min = val;
        minInput.value = val;
      }

      else if (name === "max") {
        rangeInput.max = val;
        maxInput.value = val;
      }

      else if (name === "step") {
        if (val) {
          rangeInput.step = val;
        } else {
          rangeInput.removeAttribute("step");
        }

        step.value = val || "";
      }

      else if (name === "unit") {
        unitSelect.value = val;
        valueInput.value = rangeInput.value + val;
      }

      else if (name === "value") {
        rangeInput.value = val;
        valueInput.value = val ? val + unitSelect.value : "";
        dirty = rangeInput.value !== this._defaultValue;
        this.setAttribute("data-value", rangeInput.value);
      }

      paint();
    };

    this._emit = emitCurrent;
    this._reset = reset;

    rangeInput.setAttribute("aria-label", rawTitle);

    this.setAttribute("data-value", rangeInput.value);

    paint();
  }

  attributeChangedCallback(name, oldVal, newVal) {
    if (
      this._ready &&
      this._sync &&
      oldVal !== newVal
    ) {
      this._sync(name, newVal);
    }
  }

  disconnectedCallback() {
    if (this._cleanup) {
      this._cleanup.forEach(fn => fn());
      this._cleanup = [];
    }

    if (this._endDrag) {
      this._endDrag();
    }

    this._ready = false;
    this._sync = null;
    this._emit = null;
    this._reset = null;
  }
}

if (!customElements.get("range-input")) {
  customElements.define("range-input", HTMLAdvancedRangeInput);
}
