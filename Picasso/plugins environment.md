# Plugins Environment

Every plugin runs with a set of built-in interfaces that give it access to the canvas, its own storage, and Picasso's live state.

## Environment Interfaces

| Interface  | Description                                          |
| ---------- | ---------------------------------------------------- |
| `context`  | The canvas `window` reference                        |
| `Data`     | Per-plugin persistent storage                        |
| `env`      | State object describing the current canvas selection |
| `sheet`    | Live reference to the canvas's adopted stylesheet    |
| `onChange` | Reactivity hook for real-time state changes          |
| `apis` | a central object that holds all interfaces above under one namespace |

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
| Get the object | `const data = env.Data.Data();` |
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

## sheet

| Property | Type            | Description                                                                                                                                      |
| -------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sheet`  | `CSSStyleSheet` | A live reference to the adopted stylesheet inside the canvas. Gives you full access to the CSS rule objects, so you can modify the page's styles. |


---