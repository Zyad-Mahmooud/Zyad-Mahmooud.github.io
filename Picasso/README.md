<div align="center">

# Picasso

### Draw your site. Own your code.

**Picasso** is a visual HTML & CSS editor that lets you design, inspect, and modify real web pages — visually or directly through code.

Bring an existing page, start with a blank document, or build on top of your own HTML and CSS. Work directly with the elements and styles that make up your page, switch between visual editing and code whenever you need, and export the result as code you own.

> *No proprietary design format. No mandatory framework. No AI dependency.*  
> **Your HTML. Your CSS. Your code.**

<p align="center">
  <a href="https://zyad-mahmooud.github.io/Picasso"><strong>Open Picasso</strong></a>
  ·
  <a href="https://github.com/zyad-mahmooud/Picasso"><strong>Source Code</strong></a>
  ·
  <a href="https://github.com/Zyad-Mahmooud/Picasso/blob/main/Plugins.md"><strong>Plugin Guide</strong></a>
</p>

</div>

---

## What Makes Picasso Different?

Most visual design tools work with their own representation of a design and eventually translate it into code.

Picasso takes a different approach: it works with the actual **HTML document** and **CSS stylesheets** inside a live browser environment. That means you're not just arranging visual objects on a canvas — you're editing the real elements, properties, and CSS rules responsible for what you see.

<details>
<summary><strong>What does this mean in practice?</strong></summary>

<br>

- Select an actual DOM element and inspect its structure.
- Modify existing CSS rules instead of relying exclusively on inline styles.
- Work with matched CSS rules and their cascade.
- Preserve stylesheet structure, including responsive rules.
- Move between visual editing and source-code editing.
- Make changes while keeping the document live and interactive.

The visual workspace is an interface to the real web document, not a separate design representation that needs to be translated later.

</details>

---

## Explore the Workspace

### 1. Visual CSS Editing
*Design through controls, not endless manual declarations.*

<details>
<summary><strong>Explore the capabilities</strong></summary>

<br>

Picasso provides a visual CSS editing environment with controls for a broad range of CSS properties:

- Typography and text styling.
- Colors and background properties.
- Gradients and gradient customization.
- Borders, outlines, and radii.
- Box shadows, text shadows, and drop shadows.
- Filters and visual effects.
- Dimensions, spacing, and positioning.
- Flexbox and Grid layouts.
- Transforms and other visual properties.

Color editing includes interactive color pickers and a reusable color palette. The goal is to make CSS properties easier to discover, understand, and manipulate without hiding the underlying CSS.

</details>

### 2. Work with the Real DOM
*Your page is the workspace.*

Picasso provides direct access to the document structure. You can inspect and modify elements, work with their properties, and manage the structure of the page without leaving the visual environment.

This includes:

- Element selection and inspection.
- DOM tree exploration.
- Structural modifications.
- Adding and editing elements.
- Copying and pasting elements.
- Working with existing page content.

You're not limited to styling what already exists — you can work on the document itself.

### 3. HTML & CSS Code Editor
*Visual editing when it's convenient. Source code when it's necessary.*

Picasso includes dedicated HTML and CSS code editors powered by **CodeMirror**. You can directly edit your document and stylesheets, then see those changes reflected in the visual workspace.

Use whichever approach makes sense for the task:

- Build visually.
- Write HTML directly.
- Refine CSS in code.
- Inspect visually.
- Switch back without maintaining separate versions of your work.

The code editor isn't an export-only feature — it's part of the editing workflow.

### 4. Responsive Design
*One document. Different viewport sizes.*

Test your page at different viewport dimensions and work with responsive CSS. Picasso supports working with media queries, including `min-width` and `max-width` conditions, so you can inspect and modify responsive styles rather than treating mobile and desktop layouts as separate designs.

### 5. History & Editing Continuity
*Experiment without losing your progress.*

Picasso includes an integrated **undo/redo** system. Changes made through the visual workspace, code editor, and supported plugin operations can participate in the same editing history.

This means you can move between different editing approaches without treating each one as an isolated workflow — experimenting, refining, and reversing changes while maintaining continuity across the workspace.

---

## Beyond the Editor: Plugins 🧩

Picasso is designed to be extendable. The core provides the editing environment, while plugins provide additional functionality.

Instead of turning the core into a collection of unrelated tools, Picasso allows developers to build independent applications that operate within its environment — complete with their own interfaces, workflows, and persistent data.

### What Can Plugins Do?

The possibilities extend beyond adding another toolbar button. A plugin can introduce an entirely different workflow:

| Plugin Concept | What It Can Provide |
| :--- | :--- |
| **AI Design Assistant** | Generate or modify parts of an existing page. |
| **Design System Manager** | Extract, organize, and reuse visual styles. |
| **CSS Analyzer** | Inspect and analyze stylesheet properties. |
| **Grid Editor** | Visually manage complex CSS Grid layouts. |
| **Element Inspector** | Explore and inspect document elements. |
| **Design Diagnostics** | Identify visual and layout inconsistencies. |
| **Custom Developer Tools** | Build specialized utilities around the editing environment. |

These are examples of possible applications, not a limit on what plugins can become.

### A Developer-Friendly Environment

Plugins receive access to useful interfaces provided by Picasso, including:

- `context` — access to the canvas window.
- `env` — information about the current editing context and selection.
- `sheet` — access to the canvas stylesheet.
- `Data` — plugin-specific persistent storage.
- `onChange` — observe relevant canvas changes and user interactions.
- `apis` — a centralized namespace for the exposed interfaces.

Developers can build tools that interact with the actual document and stylesheets instead of reconstructing the editing environment themselves. Plugins are packaged as **ZIP** files and can be installed through the plugin manager.

> **Want to build your own?** See the [Plugin Development Guide](./Plugins.md).

---

## Bring Your Own Project

Picasso isn't restricted to starting from a predefined template. You can work with existing HTML and CSS, including projects that were created outside Picasso.

A typical workflow looks like this:

1. Bring your HTML and CSS into the workspace.
2. Inspect the existing document.
3. Modify its structure and appearance visually or through code.
4. Test different viewport sizes.
5. Refine the result using the editing tools or plugins.
6. Export your work.

This makes Picasso useful not only for creating new pages, but also for revisiting, improving, and experimenting with existing ones.

---

## Export What You Build

Your work shouldn't be trapped inside the editor. Picasso provides ways to take your project out of the workspace:

- Copy the generated HTML and CSS.
- Export a project as a **ZIP** archive.
- Include collected media assets in the project export.
- Export a React component (`Component.jsx`) alongside its stylesheet.

The result is code you can continue developing independently — Picasso is an editor, not a lock-in mechanism.

---

## Who Is Picasso For?

- **Designers:** Explore layouts, experiment with visual properties, and refine interfaces without having to write every CSS declaration manually.
- **Frontend Developers:** Inspect existing pages, work directly with DOM and CSSOM, edit source code, and use visual tools to accelerate everyday development.
- **Students and Learners:** Understand how HTML and CSS work together by experimenting with real documents and seeing the results immediately.
- **Plugin Developers:** Build independent tools and applications that extend the editing environment through Picasso's exposed interfaces.

You don't need to use every part of Picasso to benefit from it. Start with the visual editor and explore the deeper capabilities as your workflow requires.

---

## The Philosophy

Picasso follows a simple idea: **the editor should provide the environment, not dictate what you can build with it.**

The core focuses on providing a useful HTML/CSS editing experience, while plugins extend that environment with specialized functionality. Code remains accessible, the document remains yours, and the tools remain replaceable.

Whether you're making a small visual adjustment, restructuring an existing page, or developing an entirely new plugin, Picasso is designed to give you room to work.

---

## Getting Started

- **Open the web editor:** [https://zyad-mahmouod.github.io/Picasso/](https://zyad-mahmouod.github.io/Picasso/) *(no installation required to try the web version)*
- **Explore the source code:** [GitHub Repository](https://github.com/Zyad-Mahmoud/Zyad-Mahmoud.github.io)
- **Explore plugin development:** [Plugins.md](./Plugins.md)

---

## Open Source

Picasso is free and open source. You can explore its source code, use the editor, experiment with its capabilities, and develop your own extensions.

Contributions, feedback, and technical discussions are welcome.

GitHub: [Zyad-Mahmooud](https://github.com/Zyad-Mahmooud)

Repo: [GitHub Repository](https://github.com/Zyad-Mahmooud/Picasso)

Reddit: [Zyad Mahmoud](https://www.reddit.com/u/tftftffytc/s/m7N5MC89kt)

---

<p align="center">
  <strong>Picasso</strong><br>
  Draw your site 🖌️🎨
</p>
