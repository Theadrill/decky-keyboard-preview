import { definePlugin, callable } from "@decky/api";
import { PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { useEffect, useState } from "react";
import { FaKeyboard } from "react-icons/fa";

interface Status {
  enabled: boolean;
  targets: number;
  error: string;
}

const getStatus = callable<[], Status>("get_status");
const setEnabled = callable<[enabled: boolean], Status>("set_enabled");

// All preview logic lives in the backend (main.py): it injects the preview
// installer into every Steam window via the DevTools protocol — the same
// mechanism theming plugins use to reach the on-screen keyboard in Game
// Mode. This frontend only exposes the toggle and live backend status.
function Content() {
  const [status, setStatus] = useState<Status | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const s = await getStatus();
        if (alive) setStatus(s);
      } catch {}
    };
    poll();
    const id = window.setInterval(poll, 2000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const onToggle = async (v: boolean) => {
    try {
      setStatus(await setEnabled(v));
    } catch {}
  };

  return (
    <PanelSection title="Keyboard Preview">
      <PanelSectionRow>
        <ToggleField
          label="Enable preview bar"
          description="Mirrors text typed on the Steam on-screen keyboard in a themed bar attached to the keyboard. Physical keyboards are ignored by design."
          checked={!!status?.enabled}
          onChange={onToggle}
        />
      </PanelSectionRow>
      <PanelSectionRow>
        <div style={{ opacity: 0.7, fontSize: "0.85em" }}>
          {!status
            ? "Loading backend status…"
            : status.enabled
              ? `Injecting into ${status.targets} Steam window(s)` +
                (status.error ? ` — last error: ${status.error}` : "")
              : "Disabled" + (status.error ? ` (last error: ${status.error})` : "")}
        </div>
      </PanelSectionRow>
    </PanelSection>
  );
}

export default definePlugin(() => {
  return {
    // The name shown in various decky menus
    name: "Keyboard Preview",
    // The element displayed at the top of your plugin's menu
    titleView: <>Keyboard Preview</>,
    // The content of your plugin's menu
    content: <Content />,
    // The icon displayed in the plugin list
    icon: <FaKeyboard />,
    // The function triggered when your plugin unloads.
    // Backend owns the injector lifecycle; nothing to clean up here.
    onDismount() {},
  };
});
