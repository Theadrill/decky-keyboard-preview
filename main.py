import decky


# Frontend-only plugin: all functionality lives in src/index.tsx.
# The backend intentionally performs no privileged operations and
# requests no "_root" flag in plugin.json.
class Plugin:
    async def _main(self):
        decky.logger.info("Keyboard Preview loaded (frontend-only plugin).")

    async def _unload(self):
        decky.logger.info("Keyboard Preview unloaded.")

    async def _uninstall(self):
        pass
