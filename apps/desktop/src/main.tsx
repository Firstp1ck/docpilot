import { createRoot } from "react-dom/client";
import { isTauri } from "@tauri-apps/api/core";
import { qualificationEnabled } from "./entrypoint";
const root = createRoot(document.getElementById("root")!);
if (qualificationEnabled(location.search, isTauri(), import.meta.env.DEV, import.meta.env.VITE_ENABLE_QUALIFICATION)) {
  const [{ SuperDocHost }] = await Promise.all([
    import("./editor/SuperDocHost"),
    import("./editor/qualification.css"),
  ]);
  root.render(<SuperDocHost />);
} else {
  const app = Promise.all([import("./App"), import("./style.css")]);
  const { renderBootScreen } = await import("./boot");
  renderBootScreen(root);
  try {
    const [{ App }] = await app;
    root.render(<App />);
  } catch (error) {
    renderBootScreen(root, error instanceof Error ? error.message : String(error));
  }
}
