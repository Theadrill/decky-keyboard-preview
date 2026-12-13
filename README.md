# Keyboard Preview (Decky plugin)

A Decky plugin that shows a live preview bar of the text typed on the
Steam on-screen keyboard (OSK), attached to the keyboard edge.

## Why

In Game Mode the on-screen keyboard covers the bottom (or top) of the
screen, and fullscreen apps cannot be pushed up the way Windows does
with its touch keyboard. When the text field is covered you end up
typing blind — and sending messages full of typos. This plugin mirrors
the text you type **on the virtual keyboard** in a slim themed bar, so
you can proofread before sending. It deliberately ignores physical
keyboards: with a physical keyboard (and the OSK closed) you can
already see the field, and mixing the forwarded physical input path
into the preview would double-count characters.

## How it works

Decky frontend plugins execute in Steam's shared JS context, while the
OSK panel renders in a per-window document (Gamepad UI / overlay).
Page-local frontend code therefore never sees the panel — verified
empirically on SteamOS. Like theming plugins (e.g. CSS Loader), this
plugin does its work from the **backend**: a Python thread enumerates
steamwebhelper's DevTools targets on `127.0.0.1:8080` and evaluates
the preview installer in every document, present and future
(`Page.addScriptToEvaluateOnNewDocument`). The frontend only exposes
an enable/disable toggle and live backend status.

In-page, the installer:

- Hooks the `VirtualKeyboardManager`'s `OnTextEntered` signal (found
  via the keyboard panel's React fiber). That signal fires after
  shift/caps/dead-key composition, so accented characters appear
  composed in the preview.
- Applies a **path filter**: dispatches originating from
  `OnForwardKeyEvent` (physical keyboard forwarded through IBus/Steam
  IM) are suppressed. Only OSK-originated typing (`TypeKeyInternal`:
  touch, gamepad, mouse on the keys) reaches the preview.
- Paste mirroring: the OSK paste key synthesizes Ctrl+V natively and
  bypasses the dispatch path, so the installer wraps
  `SendClientPasteCommand` and mirrors the clipboard text at the
  caret via `navigator.clipboard.readText()`. The backend grants
  clipboard-read for Steam's own loopback origin via CDP
  (`Browser.grantPermissions`) at startup; if unavailable, pastes
  are simply not mirrored.
- Samples the panel's computed styles every tick (used background,
  `--foreground-color`, `--key-*`, fonts), so the bar follows Steam
  keyboard skins and Decky/CSS-Loader themes indirectly — including
  themes applied while the keyboard is open.
- Clears the buffer when the active text element changes. It mirrors
  this keyboard session's typed text (not pre-existing field content,
  and not pasted text — paste bypasses the dispatch path).

## Coexistence with other Decky plugins

- No Steam page is ever reloaded or navigated by this plugin.
- The injected script registration is explicitly removed again when
  the plugin is stopped/unloaded, and the in-page installer removes
  every trace of itself (bar, styles, hooks, wrapped methods).
- The bar is `pointer-events: none`, lives outside the keyboard
  layout, and uses a uniquely-named guard global, so it does not
  interfere with CSS Loader themes or other plugins' injections.
- The only endpoint contacted is the loopback DevTools interface of
  the local steamwebhelper; no network access, no system files, no
  extra privileges (the plugin requests no `_root` flag).
- `websockets` (BSD-3-Clause) is vendored under `py_modules/` for the
  backend's CDP client.

## Install

### From the Decky plugin store

Not yet submitted — pending full on-device testing (see roadmap).

### Manual install (zip)

Build the plugin (below), then install the release zip via Decky
settings ("Install Plugin from ZIP"), or unpack it into
`~/homebrew/plugins/decky-keyboard-preview/` and restart the loader:

```bash
sudo systemctl restart plugin_loader
```

### Development install

```bash
pnpm i
pnpm run build
cp -r dist py_modules main.py package.json plugin.json README.md LICENSE ~/homebrew/plugins/decky-keyboard-preview/
sudo systemctl restart plugin_loader
```

## Build from source

Requires Node.js >= 16.14 (developed with Node 22) and **pnpm v9**:

```bash
npm i -g pnpm@9   # if pnpm is not installed
pnpm run build    # outputs dist/index.js
```

The backend is plain Python (loader-provided); `websockets` is
vendored in `py_modules/`, so no pip install is needed at runtime.

## Known limitations

- Mirrors OSK-typed text only, by design (see above).
- Text typed on a physical keyboard is not mirrored (by design);
  pasted text is mirrored only when clipboard access is available.
- The bar shows the latest ~140 characters of the current session.
- Internal hooks (DevTools endpoint, React fiber, manager signal,
  method names) follow the current Steam client internals; a future
  Steam update may require adjustments.
- The Steam client does not expose the target field's existing
  content or type (verified against the raw native activation
  message: it carries only controller index, dismiss/chord flags,
  app id and optional geometry). The preview therefore mirrors only
  text typed during the current keyboard session, and password
  fields cannot be detected — typed characters are mirrored there
  too, like in any other field.
- The preview caret starts at the end of the session buffer; the
  field's pre-existing text and caret position are not exposed.
- Tested on the SteamOS Stable channel only; the Beta channel is
  untested.

## Roadmap to the Decky store

1. Full on-device testing (Stable + Beta SteamOS channels).
2. Bump `version` in `package.json`, tag a release with the plugin zip.
3. Open a PR on
   [SteamDeckHomebrew/decky-plugin-database](https://github.com/SteamDeckHomebrew/decky-plugin-database)
   adding this repo as a submodule under `plugins/decky-keyboard-preview`.

## Credits

- Built on the official
  [decky-plugin-template](https://github.com/SteamDeckHomebrew/decky-plugin-template)
  and [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader)
  by SteamDeckHomebrew.
- The backend DevTools-injection architecture follows the precedent
  of [CSS Loader](https://github.com/suchmememanyskill/decky-css-loader),
  whose backend reaches Steam windows (including the Game Mode
  keyboard) through the same per-target injection mechanism.
- `websockets` is vendored under `py_modules/` (BSD-3-Clause; see
  its license file there).

## License

BSD-3-Clause. See [LICENSE](LICENSE) (the original Decky plugin
template license notice is preserved at the bottom of that file).
Vendored `websockets`/`typing_extensions` keep their own licenses
inside `py_modules/`.
