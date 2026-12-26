var ControllersCount = 0;
function insertController(obj) {
    let container = document.querySelector(`#${obj.section}`);
    if(!container) {
          insertSection({
            title: obj.section
          });
         container = document.querySelector(`#${obj.section}`);
        }
    
    let w = document.createElement("div");
    w.classList.add("inserted-controller"); // ✅ أضف الـ class للعنصر نفسه
    
    var wrapper = w.attachShadow({mode: "open"});
    
    function LoadCSS(link) {
      let styling = document.createElement("link");
    styling.rel = "stylesheet";
    styling.href = link;
    return styling;
    }
    var styling2 = document.createElement("style");
    styling2.innerHTML = obj.css;
    wrapper.appendChild(LoadCSS("./custom-elements.css"));
    wrapper.appendChild(LoadCSS("./basic.css"));
    wrapper.appendChild(styling2);
    wrapper.innerHTML += obj.html;
    container.appendChild(w);
  if(typeof obj.onLoad === "function") {
        obj.onLoad(wrapper);
    }
  if(typeof obj.onChange === "function") {
        let controls = wrapper.querySelectorAll("*");
        controls.forEach(ctrl => {
      ctrl.addEventListener("input", () => {
        obj.onChange(wrapper,"whileChange");
        if(window.parent != window.self) {
          if(window.parent.Objects) {
            window.parent.Objects.trigger = "whileChange";
          }
        }
        });
      ctrl.addEventListener("change", () => {
         obj.onChange(wrapper,"afterChange");
         if(window.parent != window.self) {
          if(window.parent.Objects) {
            window.parent.Objects.trigger = "afterChange";
          }
        }
        });
 ctrl.addEventListener("pointerdown", () => {
        obj.onChange(wrapper,"beforeChange");
        if(window.parent != window.self) {
          if(window.parent.Objects) {
            window.parent.Objects.trigger = "beforeChange";
          }
        }
        });
    });
    
    
    
 let observer = new MutationObserver(() => {
      if(typeof obj.onChange === "function"){
            obj.onChange(wrapper,"whileChange");
            if(window.parent != window.self) {
          if(window.parent.Objects) {
            window.parent.Objects.trigger = "whileChange";
          }
        }
        }
    });
    
    observer.observe(wrapper, {
        attributes: true,
        childList: true,
        subtree: true,
        characterData: true
    });
}
ControllersCount++;
}
window.parent.insertController = insertController;