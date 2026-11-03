# Platform Interface

The platform package is the sole renderer-safe interface to Electron capabilities and packaged renderer routes.

- [[renderer]] consumes the bridge.
- [[desktop-runtime]] implements the native adapters.
- [[packages/platform/src/application-shortcuts.ts]]
- [[packages/platform/src/desktop-ipc-contract.ts]]

## Desktop bridge

A typed capability catalog defines IPC parity across renderer helpers, preload methods, handlers, subscriptions, and tests.

Desktop capabilities are first-class platform interfaces, not incidental browser
fallbacks. This is the only renderer-safe package that may read
`window.graneriDesktop`.
Renderer code must access desktop capabilities through this package.
`desktopIpcContract` is the authoritative capability-to-channel catalog for
invoke, send, subscription, and test-only IPC. The typed bridge must have exact
method parity with that catalog, preload methods are derived from it, and the
main process fails startup when a required handler is missing, duplicated, or
unexpected. Desktop builds bundle the preload so the shared catalog does not
become a packaged runtime dependency.
The Accessibility guide exposes dismiss, native accent color, renderer-ready,
and drag-start actions through the catalog. Electron accepts accent/ready/drag
requests only from the guide window's own webContents, so the main renderer
cannot initiate an app-file drag.
Local capability methods follow the same exact catalog: load by renderer scope,
authorize a typed path reference, open the native folder picker, and revoke.
Their renderer-safe result is always an opaque `{ id, label }` descriptor.
Absolute paths and execution receipts remain Electron-owned and are never part
of the platform bridge response.

## Native renderer commands

Native commands cross the typed bridge and reuse renderer action owners instead of synthesizing keyboard input or mutating renderer state in Electron.

Native application-menu commands and Electron-owned shortcuts that act on
renderer state cross this same bridge as typed semantic commands. Electron must
not synthesize keyboard input; renderer command owners share the action handlers
used by web shortcuts and editable surfaces. The shared application-shortcut
catalog owns user-facing labels, keycaps, and Electron accelerators so the native
menu and renderer shortcut reference remain aligned. Keyboard Shortcuts opens
through this command path from the native Help menu, while Command-Slash invokes
the same renderer-owned floating right sheet on the web.
[[apps/web/src/components/sidebar/keyboard-shortcuts-sheet.tsx]] renders the
searchable reference through the shared sheet floating variant without a
backdrop, and returns keyboard focus to the Help button when dismissed.
[[packages/ui/src/components/sheet.tsx]] supports floating placement on the left
or right; the root's modal setting controls backdrop and focus behavior
independently of visual style. Select All is intercepted in
[desktop-view-commands.mjs](../apps/desktop/src/desktop-view-commands.mjs)
before Chromium can select the whole document, then
[[apps/web/src/lib/application-command.ts]] scopes it through
[[apps/web/src/lib/desktop-select-all.ts]] to the focused editable surface.

## Renderer routes

One platform manifest identifies packaged renderer routes for the desktop protocol.

Renderer route ownership lives in `packages/platform/src/renderer-routes.mjs`.
The packaged desktop protocol must use that manifest to decide whether an
`app://ui` pathname is a renderer route. Desktop protocol code must not carry a
private duplicate list of renderer route prefixes.
The Accessibility guide is a dedicated packaged renderer route, not a normal
application navigation destination.
