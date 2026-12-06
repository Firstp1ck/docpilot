export function qualificationEnabled(search: string, tauri: boolean, development: boolean, optIn?: string): boolean {
  return !tauri && (development || optIn === "1") && new URLSearchParams(search).get("mode") === "qualification";
}
