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

- Hooks the `VirtualKeyboardManager`'s `OnTextEntered` signal (found
  via the React fiber of the keyboard panel). That signal fires after
  shift/caps/dead-key composition, so accented characters appear
  composed in the preview.
- Path filter: dispatches that originate from `OnForwardKeyEvent`
  (physical keyboard forwarded through IBus/Steam IM) are suppressed —
  synchronously via a wrapped method, with a stack-inspection safety
  net. Only OSK-originated typing (`TypeKeyInternal`: touch, gamepad,
  mouse on the keys) reaches the preview.
- The bar samples the keyboard panel's computed CSS variables
  (`--background-color`, `--foreground-color`, `--key-*`, fonts) every
  tick, so it follows Steam keyboard skins and Decky/CSS-Loader
  themes indirectly. It is `pointer-events: none` and lives outside
  the keyboard layout, so it never steals touches or triggers the
  panel's `ResizeObserver`.
- The buffer clears when the active text element changes. It mirrors
  this keyboard session's typed text (not pre-existing field content,
  and not pasted text — paste bypasses the dispatch path).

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
cp -r dist package.json plugin.json main.py README.md LICENSE ~/homebrew/plugins/decky-keyboard-preview/
sudo systemctl restart plugin_loader
```

## Build from source

Requires Node.js >= 16.14 (developed with Node 22) and **pnpm v9**:

```bash
npm i -g pnpm@9   # if pnpm is not installed
pnpm i
pnpm run build    # outputs dist/index.js
```

## Known limitations

- Mirrors OSK-typed text only, by design (see above).
- Text pasted into the field and text typed on a physical keyboard are
  not mirrored.
- The bar shows the latest ~140 characters of the current session.
- Internal hooks (React fiber, manager signal, method names) follow
  the current Steam client internals; a future Steam update may
  require adjustments.

## Roadmap to the Decky store

1. Full on-device testing (Stable + Beta SteamOS channels).
2. Bump `version` in `package.json`, tag a release with the plugin zip.
3. Open a PR on
   [SteamDeckHomebrew/decky-plugin-database](https://github.com/SteamDeckHomebrew/decky-plugin-database)
   adding this repo as a submodule under `plugins/decky-keyboard-preview`.

## License

BSD-3-Clause. See [LICENSE](LICENSE) (the original Decky plugin
template license notice is preserved at the bottom of that file).
