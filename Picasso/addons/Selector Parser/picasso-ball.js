window.FBallTarget = null;

function Parse(html) {
  const vDOM = new DOMParser();
  const page = vDOM.parseFromString(html, "text/html");
  return page.querySelector("body > *");
}

window.actions = {
  del: function(element) {
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = false;
    }
    var Trash = [];
    if (element && element.localName != "body" && element.localName != "html") {
      var { parentElement, parentNode, parent } = element;
      for (rule of Paint.getMatched(element)) {
        if (rule) {
          Trash.push(rule);
        }
      }
      var childrens = element.querySelectorAll("*");
      if (childrens.length >= 1) {
        for (children of childrens) {
          if (children) {
            for (rule of Paint.getMatched(children)) {
              if (rule) {
                Trash.push(rule);
              }
            }
          }
        }
      }
      for (pice of Trash) {
        Notification({
          type: "CSSOM",
          trigger: "del",
          cssText: pice.rule.cssText,
          parentStyleSheet: pice.rule.parentStyleSheet,
          parentRule: pice.rule.parentRule,
          index: Paint.indexOf(pice.rule)
        });
        pice.styleSheet.deleteRule(Paint.indexOf(pice.rule));
      }
      Notification({
        type: "CSSOM",
        trigger: "del",
        subTrigger: "insert-finished",
        cssRules: Trash,
        element,
        node: element,
        parentElement,
        parentNode,
        parent
      });
      element.parentElement.removeChild(element);
      Notification({
        type: "DOM",
        trigger: "del",
        element,
        parentElement,
        parentNode,
        parent,
        deletedRules: Trash
      });
    }
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = true;
    }
  },
  copy: function(element) {
    if (element.tagName == "BODY" || element.tagName == "HTML") return;
    var Copy = Paint.deepCloneNodeWithStyles(element);
    window.Copied = Copy;
  },
  paste: function(element) {
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = false;
    }
    if (!window.Copied || !FBallTarget) return;
    var addedNode = Paint.deepCloneNodeWithStyles(window.Copied.cloneNode(true), FBallTarget);
    FBallTarget.appendChild(addedNode);
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = true;
    }
  },
  style: function(el) {
    if (typeof window.parent.toggleCSSEditor === "function") {
    const cssRules = Paint.getMatched(el,{
      ignore: [
       Paint.getSheetRoot("items.css"),
       Paint.getSheetRoot("Components.css"),
       Paint.getSheetRoot("defaults.css"),
       Paint.getSheetRoot("none.css"),
       Paint.getSheetRoot("reset.css"),
       ]
    });
      window.parent.Objects = {
      targetElement: el,
      targetRule: createStyleProxy(cssRules[0].rule.style),
      cssRules,
      event: window.contextmenuEvent
    };
    window.parent.console.log(
      "Picasso Ball:style",
      window.parent.Objects);
      window.parent.toggleCSSEditor();
    }
  }
};

function initContextMenu() {
  var existing = document.querySelector(`[data-function="zero"]`);
  if (existing) {
    existing.remove();
  }

  var code = `
  <div data-function="zero" class="picasso-context-menu">
    <div data-function class="picasso-menu-header">Picasso Tools</div>
    <button data-function="copy" class="picasso-menu-item">
      <span data-function>Copy</span>
      <span data-function class="shortcut">Ctrl+C</span>
    </button>
    <button data-function="paste" class="picasso-menu-item">
      <span data-function>Paste</span>
      <span data-function class="shortcut">Ctrl+V</span>
    </button>
    <div data-function class="picasso-menu-divider"></div>
    <button data-function="style" class="picasso-menu-item">
      <span data-function>Style (CSSOM)</span>
      <span data-function class="shortcut">Inspect</span>
    </button>
    <div data-function class="picasso-menu-divider"></div>
    <button data-function="del" class="picasso-menu-item danger">
      <span data-function>Delete</span>
      <span data-function class="shortcut">Del</span>
    </button>
  </div>`;
if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = false;
    }
  var DOM = Parse(code);
  DOM.innerHTML += `<style id="picasso-context-styles">
    .picasso-context-menu {
      background-color: #1a1a1a;
      border: 1px solid #d4af37;
      border-radius: 8px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.65), 0 0 8px rgba(255, 215, 0, 0.15);
      width: 190px;
      padding: 5px 0;
      display: none;
      flex-direction: column;
      position: fixed;
      z-index: 999999999999999;
      user-select: none;
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
      animation: picassoFadeIn 0.12s ease-out;
    }

    @keyframes picassoFadeIn {
      from { opacity: 0; transform: scale(0.96); }
      to { opacity: 1; transform: scale(1); }
    }

    .picasso-menu-header {
      padding: 6px 14px;
      font-size: 11px;
      font-weight: bold;
      text-transform: uppercase;
      letter-spacing: 0.8px;
      background: linear-gradient(90deg, gold, orange);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      border-bottom: 1px solid #2e2e2e;
      margin-bottom: 4px;
    }

    .picasso-menu-item {
      background: transparent;
      border: none;
      color: #e6e6e6;
      padding: 8px 14px;
      margin: 1px 5px;
      border-radius: 5px;
      font-size: 13px;
      text-align: left;
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      transition: background 0.15s, color 0.15s;
    }

    .picasso-menu-item:hover:not(:disabled) {
      background-image: linear-gradient(135deg, gold, orange, orange);
      color: #111111;
      font-weight: 600;
    }

    .picasso-menu-item:hover:not(:disabled) .shortcut {
      color: #222222;
    }

    .picasso-menu-item:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }

    .picasso-menu-divider {
      height: 1px;
      background-color: #2e2e2e;
      margin: 4px 10px;
    }

    .picasso-menu-item .shortcut {
      font-size: 11px;
      color: #888888;
    }
  </style>`;
if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = true;
    }
  if (
    !document.querySelector(`[data-function="zero"]`) &&
    window.frameElement &&
    window.frameElement.hasAttribute("floating-ball") &&
    window.frameElement.getAttribute("floating-ball") == "yes"
  ) {
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = false;
    }
    document.body.appendChild(DOM);
    if(window.parent.Picasso && window.parent.Picasso.history) {
      window.parent.Picasso.history.shouldRecord = true;
    }
  }

  const menu = document.querySelector(".picasso-context-menu");
  if (!menu) return;
  for (const item of menu.querySelectorAll("[data-function]")) {
    if(item.hasAttribute("data-function") && Object.keys(actions).includes(item.getAttribute("data-function"))) {
      item.onclick = function() {
        actions[item.getAttribute("data-function")](FBallTarget);
      };
    }
  }
  // إظهار القائمة عند النقر بالزر الأيمن
  document.addEventListener("contextmenu", e => {
    window.contextmenuEvent = e;
    // تجاهل النقر على القائمة نفسها
    if (e.target.closest(`[data-function="zero"]`)) {
      e.preventDefault();
      return;
    }

    e.preventDefault();
    FBallTarget = e.target;

    // تفعيل أو تعطيل زر اللصق بناءً على وجود عنصر منسوخ
    const pasteBtn = menu.querySelector(`[data-function="paste"]`);
    if (pasteBtn) {
      pasteBtn.disabled = !window.Copied;
    }

    // إظهار القائمة مؤقتاً لحساب أبعادها بدقة
    menu.style.display = "flex";
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const screenWidth = window.innerWidth;
    const screenHeight = window.innerHeight;

    let posX = e.clientX;
    let posY = e.clientY;

    // منع خروج القائمة من الحافة اليمنى أو السفلية للشاشة
    if (posX + menuWidth > screenWidth) {
      posX = screenWidth - menuWidth - 5;
    }
    if (posY + menuHeight > screenHeight) {
      posY = screenHeight - menuHeight - 5;
    }

    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
  });

  // إخفاء القائمة عند النقر في أي مكان خارجها
  document.addEventListener("click", e => {
    if (!e.target.closest(".picasso-context-menu")) {
      menu.style.display = "none";
    }
  });

  // إخفاء القائمة عند التمرير (Scroll) أو الضغط على زر Esc
  window.addEventListener("scroll", () => (menu.style.display = "none"), true);
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") menu.style.display = "none";
  });
}

initContextMenu();