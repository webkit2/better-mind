# better-mind

[简体中文](https://github.com/webkit2/better-mind/blob/main/README.zh-CN.md) | **English**

> **better-mind is a personal fork of [gogoga Mind Map](https://github.com/JackWeiGogoga/gogoga-mindmap).** It is not an official release by the original author, and it does not represent the original project or its author. The plugin was renamed to `better-mind` to avoid confusion with the original project, and to avoid a name or plugin ID clash with the existing Better Mind Map plugin in the community.

## Thanks to the original author

First of all, my sincere thanks to the original author, [JackWeiGogoga](https://github.com/JackWeiGogoga).

This project is based on [gogoga Mind Map](https://github.com/JackWeiGogoga/gogoga-mindmap), a complete and polished Obsidian mind-mapping plugin. This repository simply builds on the original work and adds a few adjustments to suit my own workflow.

- Original author: JackWeiGogoga
- Original project: https://github.com/JackWeiGogoga/gogoga-mindmap
- Original README: https://github.com/JackWeiGogoga/gogoga-mindmap#readme

The original copyright notice and MIT license are preserved in full, and this project is also released under the MIT license. For the plugin's features and usage, please refer to the original project's README and guides; they are not repeated here.

## My changes

This branch is currently based on version 1.52.1 of the original project. The main changes are as follows.

### 1. Edit XMind files directly

- Newer `.xmind` files (`content.json` format) can be opened and edited directly on the mind map canvas. Changes are saved back to the same file about 400 ms after you stop editing, and pending changes are flushed when the view or file is closed or switched.
- When saving, the current sheet is replaced while the original topic IDs, styles, rich-text titles, notes, structure, summaries, boundaries, callouts, relationships and control handles, images, themes, other sheets and `metadata.json` are preserved. Old `content.xml` files, stale thumbnails and unreferenced resources are cleaned up, and repeated saves do not accumulate duplicate images.
- Content that cannot be written back to XMind (for example, cross-branch summaries) is detected before saving, and an error is reported instead of writing a partial file. If a save fails, the edited state is kept and switching sheets is blocked until the problem is resolved, so no work is lost.
- If a file contains content the plugin cannot fully handle (comments, labels, markers, audio, video, attachments, missing images, unresolved links or relationships, unsupported subtopic groups or structures, and so on), the affected topics show warnings, the reason is shown at the top, and saving back to `.xmind` is disabled. The file can still be viewed and converted to a Markdown note. Legacy XMind 8 files (`content.xml`) remain read-only.
- Adds `src/xmind-edit.ts` and corresponding tests, and updates the XMind view, reading and export logic, styles and documentation.

### 2. Left-drag on empty space now selects by default

- The default for "Left-drag on empty space" is changed from Pan to Select.
- On macOS with Three Finger Drag enabled, the system treats a three-finger drag as a left-button drag, so dragging from empty space draws a selection box; dragging from a node still moves the node.
- Right- or middle-drag still pans the canvas, and two-finger scrolling still pans unless the wheel setting is changed to zoom.
- You can still switch back to Pan in settings, and Shift + drag still selects.

### 3. Linking to a note

- When a whole node is linked to a note, the original text and inline formatting are kept and `/<note name>` is appended, so the whole title still points to that note, for example `original text/note name`; an empty title shows just `[[note]]`.
- Task checkboxes and emoji markers at the start of a node stay outside the link.
- Titles that are a note name or end with `/note name` are shown on one line with an ellipsis when too long; entering edit mode shows the full text.
- Unlinking removes only the appended `/note name` and restores the original text, formatting and markers; slashes that were already part of the original text are preserved.

### 4. Floating toolbar defaults

- The "Add relationship" button is shown by default.
- Copy, paste and delete are hidden by default; keyboard shortcuts (⌘C, ⌘V, Delete) and the context menu still work.
- These buttons can still be shown, hidden and reordered in settings.

### 5. Pre-filled new-node titles

- A new direct child of the central topic starts as "New topic", and a deeper new node starts as "New node". The text is selected, so typing replaces it.
- If you press Enter or Esc or click elsewhere without typing, the pre-filled text stays. The setting "Pre-fill new node names" is on by default.
- This covers new nodes from Tab, Enter or Shift+Enter, a new sibling of the central topic, a child of a summary topic, a new floating topic, Insert parent and the outline panel. Splitting existing text, pasted or imported content, new-file templates and table-only children are not pre-filled.
- Editing existing empty nodes is unchanged.

### 6. Project name and metadata

- To distinguish this fork and avoid a name or plugin ID clash with the existing Better Mind Map plugin in the community, the project name, plugin display name and plugin ID are changed to `better-mind`, the package name is updated, and the skill folder is renamed to `better-mindmap`.
- The author metadata now points to `webkit2` and this repository. The original author credit, original project link and MIT license are kept.
- Donation prompts, the funding entry, community links and external contact links in the issue template were removed; the issue template now allows blank issues.
- These adjustments apply only to this fork and do not represent the original project or its author.

### 7. Tests and documentation

- Added or updated unit tests for direct XMind editing, note linking, floating toolbar defaults and new-node pre-fills.
- Updated related documentation, UI strings and project names and links.
- Tests and type checking pass.

## A final thank-you

Finally, thank you to everyone who uses this branch, follows it or sends feedback. Every download, use, issue and star is what keeps me maintaining this small project.

This branch is just a small addition on top of the original author's work, and it is far from perfect. If you run into a problem or have an idea, please open an issue in this repository. Contributions are welcome too.

Thank you for your patience and support. May every mind map you make be clear and easy to follow.
