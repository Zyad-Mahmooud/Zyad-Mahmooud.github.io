Picasso Plugin Development

دليل المطور لبناء الإضافات والتكامل مع بيئة Picasso

Version: Developer Documentation
Platform: Picasso – Hyper Editor
Category: Plugin Architecture & Environment API

---

1. Introduction

Picasso is designed to be an extensible HTML and CSS visual editing environment.

Rather than implementing every possible feature inside its Core, Picasso provides a set of interfaces that allow developers to extend the editor through independent plugins.

A plugin can interact with the editing Canvas, inspect and modify DOM elements, manipulate CSS rules, maintain its own persistent storage, and respond to changes in the editor's state.

The fundamental design principle is:

«Picasso provides the environment. Plugins provide the functionality.»

This approach keeps the Core focused on its primary responsibility: providing a reliable visual editing environment, while allowing developers to build specialized tools without continuously expanding the Core itself.

Plugins are not limited to a predefined set of use cases. Their functionality is determined by what developers build using the available interfaces.

2. Plugin Architecture

Each plugin operates within its own execution environment, separated from the main editor through an iframe.

This gives plugins an independent document and JavaScript execution context while providing access to Picasso's interfaces.

The plugin environment exposes six primary interfaces:

Interface| Responsibility
"context"| Reference to the Canvas window.
"Data"| Persistent, plugin-specific storage.
"env"| Current Canvas state and selection context.
"sheet"| Live reference to the Canvas stylesheet.
"onChange"| Reactivity interface for observing state changes.
"apis"| Central namespace containing the environment interfaces.

These interfaces are designed to cover different responsibilities rather than forcing plugins to implement their own infrastructure.

2.1. Separation of responsibilities

The interfaces have distinct purposes:

- "context" provides access to the Canvas browsing context.
- "env" provides information about the current editing state.
- "sheet" provides access to the stylesheet and its CSS rules.
- "Data" handles plugin-specific persistence.
- "onChange" provides a mechanism for reacting to changes.
- "apis" groups the available interfaces under one namespace.

Understanding these distinctions is important when developing plugins. For example, inspecting the selected element and modifying a stylesheet are two different operations, even though both affect the same Canvas.

3. Environment Interfaces

3.1. context — Canvas Window Reference

"context" is a reference to the actual "window" object of the Canvas.

It allows a plugin to access the Canvas browsing context rather than operating exclusively on its own iframe document.

context

Because it references the Canvas window, developers can access its document and browser APIs through the normal JavaScript interfaces.

For example:

const document = context.document;

const elements = document.querySelectorAll("*");

This is particularly useful when building tools that need to inspect the document, traverse elements, or perform operations that depend on the Canvas context.

Important distinction: The plugin's own "window" and the Canvas "window" are different browsing contexts. "context" refers to the latter.

3.2. Data — Plugin Persistent Storage

Every plugin has its own persistent storage space through the "Data" interface.

This allows plugins to preserve configuration, preferences, user-defined values, and other application data independently of other plugins.

The storage interface provides the following methods:

Method| Return value| Description
"Data.set(key, value)"| —| Stores a value under a key.
"Data.get(key)"| Stored value| Retrieves a stored value.
"Data.remove(key)"| —| Removes a stored key.
"Data.has(key)"| "boolean"| Checks whether a key exists.
"Data.key()"| "Array"| Returns the existing keys.
"Data()"| "Object"| Returns the interactive storage object.

Supported values

The storage interface accepts serializable data structures, including:

- Strings
- Numbers
- Objects
- Arrays
- Other serializable values

DOM references and other object references, such as "HTMLDivElement", are not supported as persistent values.

The distinction is important: storage is intended for data, not live references to browser objects.

Basic usage

// Save plugin configuration
Data.set("theme", "dark");

Data.set("settings", {
    animations: true,
    opacity: 0.8
});

// Retrieve stored values
const theme = Data.get("theme");
const settings = Data.get("settings");

// Check for an existing key
if (Data.has("theme")) {
    console.log(Data.get("theme"));
}

// Remove stored data
Data.remove("theme");

Interactive storage object

In addition to the standard methods, "Data()" exposes the current storage state as a regular JavaScript object.

const data = Data();

The returned object is interactive. Developers can use ordinary JavaScript expressions to manipulate the plugin's stored state.

// Assign a new value
data.username = "Ana";

// Assign another value
data.age = 90;

// Remove a value
delete data.age;

Changes made through this object are reflected in the plugin's actual storage state.

This provides two ways to work with storage:

1. Explicit operations through "Data.set()", "Data.get()", and the other methods.
2. Direct property access through the interactive object returned by "Data()".

Choose whichever approach makes the implementation clearer.

When should you use Data?

Use it for information that belongs to the plugin itself:

- API configuration.
- User preferences.
- Selected themes.
- Component configurations.
- Saved plugin settings.
- Custom presets.

Avoid using it to store live DOM elements or CSS rule references.

---

3.3. env — Canvas State

"env" represents the current state of the Canvas.

It provides information about the currently selected element, its matching CSS rules, and the event associated with the current state.

This interface is particularly important for plugins that operate on the user's current selection.

Available properties

Property| Type| Description
"env.targetElement"| "HTMLElement"| Reference to the currently selected DOM element.
"env.targetRule"| "CSSStyleRule"| The strongest matched CSS rule for the selected element.
"env.cssRules"| "Array"| Array of CSS rules matching the selected element.
"env.event"| "Event"| Event that triggered the current state.

targetElement

"targetElement" provides direct access to the currently selected DOM node.

const element = env.targetElement;

This allows developers to inspect and manipulate the selected element through standard DOM APIs.

For example:

const tagName = env.targetElement.tagName;

console.log(tagName);

You can also inspect its attributes, classes, children, and other DOM properties.

const classes = env.targetElement.classList;

const attributes = env.targetElement.attributes;

This is useful for building:

- DOM inspectors.
- Element information panels.
- Accessibility inspection tools.
- Custom element manipulation tools.
- Selection-aware plugin interfaces.

targetRule

"targetRule" provides the strongest matched CSS rule associated with the selected element.

const rule = env.targetRule;

When multiple CSS rules match an element, Picasso resolves the strongest matching rule and exposes it through this property.

For example, if eight matching rules are available, the selected rule is the last one in the resolved array:

rules[rules.length - 1];

This means developers do not need to independently reproduce Picasso's rule-selection process just to access the selected rule.

The property provides a "CSSStyleRule", which exposes the standard CSSOM interface.

For example:

const rule = env.targetRule;

// Read a declaration
const color = rule.style.color;

// Modify a declaration
rule.style.setProperty("color", "red");

// Remove a declaration
rule.style.removeProperty("color");

This is particularly useful for building property editors, styling tools, and custom CSS controls.

Important: "targetRule" represents the selected CSS rule, not the complete computed style of the element. These are different concepts in CSS.

cssRules

"cssRules" provides the collection of CSS rules matching the currently selected element.

const rules = env.cssRules;

This is useful when a plugin needs to inspect multiple matching rules instead of relying exclusively on "targetRule".

For example:

for (const rule of env.cssRules) {
    console.log(rule.cssText);
}

Possible use cases include:

- CSS rule inspection.
- Cascade analysis.
- Rule comparison.
- Custom CSS debugging interfaces.
- Developer-oriented styling tools.

event

"event" provides the event associated with the current state.

const event = env.event;

This allows plugins to access the event context exposed by Picasso.

The exact event types and lifecycle behavior should be determined from the corresponding event documentation rather than assumed from the existence of this property.

---

3.4. sheet — Live Stylesheet Reference

"sheet" provides direct access to the Canvas's adopted stylesheet through a "CSSStyleSheet" reference.

sheet

Unlike accessing an individual selected rule through "env.targetRule", "sheet" gives developers access to the stylesheet itself.

This is an important distinction.

"env.targetRule" is selection-oriented.

"sheet" is stylesheet-oriented.

Through the standard CSSOM API, developers can inspect and manipulate stylesheet rules.

For example:

// Access the stylesheet rules
const rules = sheet.cssRules;

// Iterate through all rules
for (const rule of rules) {
    console.log(rule.cssText);
}

Developers can also use standard CSSOM operations:

// Insert a CSS rule
sheet.insertRule(
    ".my-component { color: red; }",
    sheet.cssRules.length
);

// Delete a CSS rule
sheet.deleteRule(0);

The reference is live, meaning it refers to the stylesheet inside the Canvas rather than a detached copy.

Consequently, changes made through this interface operate on the actual stylesheet.

When should you use sheet instead of targetRule?

Use "env.targetRule" when your plugin is focused on the currently selected element and its strongest matched rule.

Use "sheet" when your plugin needs to work with the stylesheet as a whole.

Examples:

Requirement| Recommended interface
Change the selected element's color| "env.targetRule"
Inspect the selected element| "env.targetElement"
Inspect matching CSS rules| "env.cssRules"
Search through stylesheet rules| "sheet"
Insert a new CSS rule| "sheet"
Build a stylesheet inspector| "sheet"

---

3.5. onChange — Reactivity Interface

Picasso exposes "onChange" as a reactivity interface for observing real-time state changes.

This is important for plugins whose interfaces depend on the current Canvas state.

For example, consider a plugin that displays information about the selected element.

Without a reactive mechanism, the plugin would need to implement its own strategy for detecting when the selection changes.

With Picasso's reactivity interface, the plugin can integrate with the editor's state-change mechanism instead.

Typical use cases include:

- Updating a property panel when the selection changes.
- Refreshing element information.
- Synchronizing plugin interfaces with the Canvas.
- Responding to changes in the editor's state.

The exact subscription signature, callback arguments, and lifecycle rules belong to the dedicated "onChange" API documentation.

Do not assume that it behaves like React's "useEffect" or any particular event-listener implementation.

---

3.6. apis — Central Interface Namespace

In addition to exposing the interfaces individually, Picasso provides "apis", a central object that groups the environment interfaces under one namespace.

Its purpose is to provide a unified access point to the plugin environment.

The individual interfaces remain conceptually separate, even when accessed through a shared namespace.

This organization makes the environment easier to discover and gives developers a centralized representation of the capabilities exposed by Picasso.

---

4. Combining the Interfaces

The real value of the environment becomes more apparent when multiple interfaces are used together.

Consider a plugin that provides a custom styling panel.

It may need to:

1. Identify the currently selected element.
2. Read its matching CSS rule.
3. Display the current property values.
4. Allow the user to change those values.
5. Preserve the plugin's own configuration.

Each responsibility maps naturally to an existing interface.

Operation| Interface
Identify the selected element| "env.targetElement"
Access its CSS rule| "env.targetRule"
Inspect matching rules| "env.cssRules"
Modify the stylesheet| "sheet"
Store plugin preferences| "Data"
Observe state changes| "onChange"

This separation allows developers to build sophisticated tools without coupling every feature to the same interface.

5. Example: Building a Selection-Aware Styling Tool

The following example illustrates how a plugin could use the environment interfaces to build a simple color editor.

The example focuses on the interaction between the Canvas state and CSSOM.

function getSelectedRule() {
    return env.targetRule;
}

function getSelectedElement() {
    return env.targetElement;
}

function updateColor(color) {
    const rule = getSelectedRule();

    if (!rule) return;

    rule.style.setProperty(
        "background-color",
        color
    );
}

function getCurrentColor() {
    const rule = getSelectedRule();

    if (!rule) return null;

    return rule.style.getPropertyValue(
        "background-color"
    );
}

The plugin's UI can call "updateColor()" when the user chooses a new color.

It can also use "getCurrentColor()" to display the current declaration.

The example deliberately separates the UI from the CSSOM operations. This makes it easier to extend the plugin with additional controls without changing the underlying environment integration.

6. Example: Plugin Configuration

A plugin can use its own storage to preserve configuration between sessions.

const defaults = {
    theme: "dark",
    showAdvanced: false,
    lastColor: "#ff0000"
};

// Initialize default values
if (!Data.has("settings")) {
    Data.set("settings", defaults);
}

// Read settings
const settings = Data.get("settings");

// Update settings
settings.theme = "light";

Data.set("settings", settings);

This example demonstrates a common pattern: initialize default configuration once, then retrieve and update it when needed.

For simple direct manipulation, the interactive "Data()" object can also be used.

7. Recommended Plugin Project Structure

A plugin can organize its files according to its own requirements.

A typical project might look like this:

MyPlugin/
│
├── manifest.json
├── index.html
│
├── scripts/
│   ├── main.js
│   ├── environment.js
│   └── handlers.js
│
├── styles/
│   └── main.css
│
└── assets/
    ├── icon.png
    └── images/

This is an organizational recommendation, not a mandatory directory structure.

The important requirement is that the plugin's manifest and entry point are correctly configured for the Picasso installation system.

Developers are free to organize the internal implementation according to the complexity of their plugin.

For example, a small plugin may need only:

MyPlugin/
├── manifest.json
└── index.html

There is no reason to introduce unnecessary architectural complexity into a small extension.

8. Design Philosophy and Development Guidelines

Picasso's plugin architecture is based on a simple principle: expose useful capabilities without unnecessarily restricting how developers use them.

A plugin developer should understand the available interfaces and choose the appropriate one for each task.

Some recommendations:

8.1. Keep responsibilities separate

Avoid mixing UI rendering, storage operations, and Canvas manipulation into one large function.

Separate these concerns so that the plugin remains maintainable.

8.2. Use the appropriate interface

Do not use stylesheet-wide operations when a selected-rule operation is sufficient.

Likewise, do not treat the selected CSS rule as a replacement for the entire stylesheet.

8.3. Keep persistent data serializable

Store configuration and values rather than live browser references.

This keeps plugin storage focused on persistent application data.

8.4. Avoid unnecessary dependencies

Picasso already exposes several useful browser and editor interfaces.

Before introducing another library or implementing a custom subsystem, evaluate whether the existing environment is sufficient.

8.5. Build independently

A plugin should own its internal UI, logic, and implementation.

Picasso provides the integration points; the plugin should remain responsible for its own functionality.

---

9. What Can You Build?

The plugin architecture is not limited to a particular category of tools.

Some possible extensions include:

Plugin Category| Possible Functionality
Developer Tools| DOM inspectors, CSS inspectors, debugging utilities.
Styling Tools| Custom property editors, color tools, gradient editors.
Component Libraries| Reusable UI components and element collections.
AI Integrations| AI-assisted CSS editing and external API integrations.
Customization| Editor themes and personalized interfaces.
Productivity| Presets, shortcuts, reusable configurations.
Analysis Tools| Stylesheet inspection and CSS rule analysis.

These are examples of possible plugin applications, not a predefined list of supported plugin types.

The actual possibilities depend on the interfaces exposed by Picasso and the functionality implemented by the developer.

10. Final Thoughts

Picasso does not attempt to turn its Core into an implementation of every conceivable developer tool.

Instead, it provides an environment that other applications can build upon.

The Canvas, DOM references, CSSOM access, persistent storage, and reactivity interface provide the foundation for independent extensions.

This architecture makes the plugin system more than a way to add buttons or panels to the editor.

It provides a way to develop entirely new tools around the existing editing environment.

Picasso is the platform. The plugin is the product.

Build what you need, integrate with the available interfaces, and extend the editor without unnecessarily expanding its Core.
