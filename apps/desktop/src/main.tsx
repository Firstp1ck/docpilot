import { createRoot } from "react-dom/client";
const root = createRoot(document.getElementById("root")!);
if (new URLSearchParams(location.search).get("mode") === "qualification") {
  const [{ SuperDocHost }] = await Promise.all([
    import("./editor/SuperDocHost"),
    import("./editor/qualification.css"),
  ]);
  root.render(<SuperDocHost />);
} else {
  const [{ App }] = await Promise.all([import("./App"), import("./style.css")]);
  root.render(<App />);
}
