import type { Root } from "react-dom/client";
import { PreferencesProvider, applyStoredAppearance } from "./preferences";
import { StartupScreen } from "./components/StartupScreen";
import "./tokens.css";
import "./startup.css";

/** Paints the startup screen while the app chunk and its stylesheet still load. With `error`,
 *  it marks loading the interface as failed and offers a reload. */
export function renderBootScreen(root: Root, error?: string) {
  applyStoredAppearance();
  root.render(
    <PreferencesProvider>
      <StartupScreen
        animateIn={!error}
        error={error}
        onRetry={() => location.reload()}
        progress={{
          interface: error ? "failed" : "pending",
          settings: "pending",
          skill: "pending",
          providers: "pending",
        }}
      />
    </PreferencesProvider>,
  );
}
