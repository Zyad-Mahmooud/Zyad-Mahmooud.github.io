# Plugins Architecture

plugins in Picasso are structure-less zip app

#### structure
````
plugin.zip/
assets/icon.png
index.html
app.css
manifest.json
````

#### explanation

structure above is just an example, since plugins has free structure you can build your app in the way you like but you have to step one small rule 🤏

backing up into the Architecture

````
plugin.zip/
assets/icon.png
index.html
app.css
manifest.json <- required !
````

if you haven't set your manifest the plugin will be automatically rejected so make sure you've added your manifest.json and you've write it currently

- how dose should looks like 🤔

don't worry, it's easy

manifest.json

````
{
  "name": "Shape & Motion Studio",
  "app_name": "Shape & Motion Studio ✂️",
  "description": "Visual clip-path editor (drag polygon points, circle, ellipse, inset) + one-click animations with auto-generated @keyframes.",
  "entry": "index.html",
  "icon": "assets/icon.png"
}

````


# Plugins Environment

Every plugin runs with a set of built-in interfaces that give it access to the canvas, its own storage, and Picasso's live state.

## Environment Interfaces

| Interface  | Description                                          |
| ---------- | ---------------------------------------------------- |
| `context`  | The canvas `window` reference                        |
| `Data`     | Per-plugin persistent storage                        |
| `env`      | State object describing the current canvas selection |
| `styleSheet`    | Live reference to the canvas's adopted stylesheet    |
| `onChange` | Reactivity hook for real-time state changes          |
| `apis` | a central object that holds all interfaces above under one namespace |
| `manifest` | an read-only object that represents your manifest.json

---

## context

| Property  | Type     | Description                                                   |
| --------- | -------- | ------------------------------------------------------------- |
| `context` | `Window` | A variable holding the actual `window` reference of the canvas |

---

## Data

`Data` is a storage space for the plugin. It exposes the following methods.

| Method             | Returns             | Description                                                                                                                                                                                                  |
| ------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `set(key, value)`  | -                   | Stores `value` under `key`. `value` can be any serializable type: strings, numbers, objects, arrays, etc. Interfaces such as `HTMLDivElement` are **not** supported, because they are references and not plain data structures. |
| `get(key)`         | The stored value    | Returns the value stored under `key`.                                                                                                                                                                        |
| `remove(key)`      | -                   | Removes `key` and its value.                                                                                                                                                                                 |
| `has(key)`         | `boolean`           | Returns whether a key with the given name exists. Useful to check safely before reading or writing.                                                                                                          |
| `key()`            | `Array`             | Returns an array of all existing keys.                                                                                                                                                                       |
| `Data()`           | `Object`            | Returns the current state of the storage as a plain, interactive object (see below).                                                                                                                         |

### `Data()` object

The returned object represents the current storage state:

| Key       | Example value     |
| --------- | ----------------- |
| `name`    | `"Ana"`           |
| `api_key` | `"tuwb92772-8"`   |

It is **interactive**: you can use regular JavaScript expressions instead of the methods, and your changes are reflected on the plugin's actual state.

| Goal           | Expression          |
| -------------- | ------------------- |
| Get the object | `const data = Data.Data();` |
| Assign a key   | `data.age = 90;`    |
| Remove a key   | `delete data.age;`  |

---

## env

`env` is a state object that represents the current state of the canvas, such as the selected element and its context.

| Property        | Type           | Description                                                                                                                                                                                                                                                  |
| --------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `targetElement` | `HTMLElement`  | The reference to the currently selected DOM node. Use it to interact with the DOM directly.                                                                                                                                                                  |
| `targetRule`    | `CSSStyleRule` | The strongest matched rule for the element. When several rules match, Picasso picks the strongest one based on the cascade. For example, if 8 rules match, the chosen rule is `rules[rules.length - 1]` (index `7`). This is how Picasso resolves the cascade for you. |
| `cssRules`      | `Array`        | The array of rules matching the selected element.                                                                                                                                                                                                            |
| `event`         | `Event`        | The event that triggered the current state.                                                                                                                                                                                                                  |

---

## stylSheet

A live reference to the adopted stylesheet inside the canvas. Gives you full access to the CSS rule objects, so you can modify the page's styles.

## onChange

onChange — Event Observation API

"onChange" is Picasso's centralized event observation system. It allows developers to subscribe to changes and interactions happening inside the Picasso environment and react to them in real time.

Instead of implementing separate event listeners or building custom monitoring mechanisms, plugins can use a single API to observe different types of activity through a unified interface.

1. Basic Usage

```
const observer = onChange((event) => {
  console.log(event);
});
```

The callback receives an event object whenever a relevant change or interaction occurs.

Each subscription is independent, allowing multiple plugins or tools to observe the same activity without interfering with one another.

2. Event Categories

The API provides access to different categories of events:

CSSOM Events

Observe CSS modifications, including changes to CSS properties.

Useful for:

- Building live CSS inspectors.
- Tracking style modifications.
- Creating design history tools.
- Synchronizing external interfaces with canvas styling.
- Detecting changes made through Picasso's editing environment.

```
onChange((event) => {
  if (event.type === "CSSOM") {
    console.log("Property:", event.prop);
    console.log("Previous:", event.oldValue);
    console.log("Current:", event.value);
  }
});
```

DOM Events

Observe DOM-related modifications, such as element and property changes.

Useful for:

- Tracking document modifications.
- Building element inspectors.
- Detecting newly added elements.
- Synchronizing external tools with document changes.
- Monitoring structural editing operations.

```
onChange((event) => {
  if (event.type === "DOM") {
    console.log("DOM modification:", event);
  }
});
```

User Interaction Events

Observe user interactions occurring within the canvas.

These include browser-supported interaction events such as:

- "click"
- "dblclick"
- "input"
- "change"
- "mouseover"
- "keydown"
- "pointerdown"
- "pointerup"

and so on as your the browser supports and it's Useful for:

- Building interaction inspectors.
- Creating contextual editing tools.
- Detecting user activity.
- Developing interactive debugging utilities.

```
onChange((event) => {
  if (event.type === "click") {
  // event is the Picasso's event wrapper
  // event.event is the click event itself
    console.log("Clicked element:", event.event.target);
  }
});
```
3. Event Object

Every callback receives an event object.

Its available properties depend on the event category and the operation that generated it.

### Common Properties

| Property | Description |
|---|---|
| `type` | Event category or interaction type. |
| `target` | The associated DOM element. |
| `event` | The original browser event, when available. |
| `trigger` | Additional information about the operation's source or stage. |
| `cssRules` | Relevant CSS rules associated with the target, when provided. |
| `prop` | The modified CSS property, when applicable. |
| `value` | The new property value, when applicable. |
| `oldValue` | The previous property value, when available. |
| `rule` | The associated CSS rule, when applicable. |

Not every property is available for every event. Developers should inspect the event category before accessing category-specific properties.

4. Trigger Information

Some events provide a "trigger" property that offers additional context about the operation.

Depending on the operation, it can identify stages or actions such as:

| Trigger | Description |
|---|---|
beforeChange| Before a modification.
whileChange| During a modification.
afterChange| After a modification.
addNode| An element addition operation.
paste| A paste operation.
property| A DOM property modification.
unknown| An unspecified source.

This additional context helps plugins distinguish between different editing operations without implementing their own tracking mechanisms.

5. Managing Subscriptions

Calling "onChange()" returns a subscription object.

```
const observer = onChange((event) => {
  console.log(event);
});
```

The returned object provides two properties:

| Property | Description |
|---|---|
"callback"| Reference to the registered callback.
"unsubscribe()"| Stops the subscription from receiving future notifications.

Unsubscribing

```
observer.unsubscribe();
```

This is particularly useful when building plugins with temporary interfaces, floating panels, or tools that should only observe changes while active.

For example:

```
let observer;

function startMonitoring() {
  observer = onChange((event) => {
    console.log(event);
  });
}

function stopMonitoring() {
  observer?.unsubscribe();
}
```

6. Practical Applications

The unified observation model makes it possible to build advanced tools without requiring each plugin to independently monitor the canvas.

Some possible applications include:

- Live CSS Inspector: Automatically update displayed CSS information when properties change.
- Design History: Track relevant modifications to build custom history interfaces.
- Element Inspector: React to user selections and interactions.
- Visual Debugger: Monitor DOM and CSSOM activity to identify unexpected changes.
- Plugin Synchronization: Keep external plugin interfaces synchronized with canvas activity.
- Change Tracking: Build modification logs and detect differences between editing states.
- Contextual Tools: Display relevant controls based on the element or operation being interacted with.

7. Complete Example

The following example demonstrates how a single subscription can handle multiple event categories:

```
const observer = onChange((event) => {

  switch (event.type) {

    case "CSSOM":
      console.log("Style modification:", {
        target: event.target,
        property: event.prop,
        previous: event.oldValue,
        current: event.value
      });
      break;

    case "DOM":
      console.log("Document modification:", event);
      break;

    case "click":
      console.log("User interaction:", event.target);
      break;

    case "input":
      console.log("Input interaction:", event.target);
      break;

  }

});

// Stop observing when no longer needed.
observer.unsubscribe();
```

Summary

"onChange" provides plugins with a unified way to observe activity inside Picasso.

Its main value is not simply event detection, but the ability to build responsive, synchronized, and context-aware tools around the editing environment.

By exposing CSSOM changes, DOM modifications, and user interactions through a common subscription interface, Picasso allows developers to focus on building functionality rather than implementing their own observation infrastructure.

## apis

just an object shows us the every available method and function in the plugin's environment, useful when you don't know where to start

```
{
  contextDocument: HTMLDocument
  styleSheet: CSSStyleSheet
  onChange: Function
  manifest: Object
  context: Window
  Data: Object
  env: Object
}
```
