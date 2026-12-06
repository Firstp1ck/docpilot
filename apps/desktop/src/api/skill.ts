import type { ApprovedSkill } from "./types";
export const skillSections = [
  "Voice and terminology",
  "Structure and headings",
  "Formatting, lists and tables",
  "Generalized examples",
];
export const skillLanguageOptions = [
  "Match reference documents",
  "German",
  "English",
  "French",
  "Italian",
] as const;

export function starterSkill(
  language = "Match reference documents",
  notes = "",
) {
  const effectiveLanguage =
    !language.trim() || language === "Match reference documents"
      ? "English"
      : language.trim();
  const audience = "Laboratory personnel and scientists";
  const extra = notes.trim() ? ` ${notes.trim()}` : "";
  const examples = [
    [
      "Use active voice",
      "The report was checked by the reviewer.",
      "The reviewer checked the report.",
    ],
    [
      "Name the action",
      "Please action this item.",
      "Review the result before release.",
    ],
    ["Use clear headings", "Information", "Review and release"],
    [
      "State a deadline",
      "As soon as possible.",
      "Complete the review by the agreed deadline.",
    ],
    [
      "Generalize people",
      "Ask the named individual.",
      "Ask the responsible reviewer.",
    ],
    [
      "Generalize identifiers",
      "Use the original record number.",
      "Use [record identifier].",
    ],
    [
      "Keep qualifications",
      "The value is acceptable.",
      "The value is acceptable when the stated checks pass.",
    ],
    [
      "Use parallel lists",
      "Checking, approve, and the filing.",
      "Check, approve, and file.",
    ],
    [
      "Explain abbreviations",
      "Send the SOP.",
      "Send the standard operating procedure (SOP).",
    ],
    [
      "Use descriptive tables",
      "Data in a long sentence.",
      "Use columns for item, result and decision.",
    ],
    [
      "Separate facts from decisions",
      "Everything looks fine.",
      "The checks passed. The reviewer approved release.",
    ],
    [
      "Give a next step",
      "There was an error.",
      "The save failed. Choose a new filename and retry.",
    ],
  ];
  return `---\nname: writing-formatting\nschema_version: 1\ndescription: Reusable company writing and formatting guidance\nlanguage: ${JSON.stringify(effectiveLanguage)}\naudience: ${JSON.stringify(audience)}\n---\n\n## Voice and terminology\nWrite in ${effectiveLanguage} for ${audience}. Preserve technical meaning, numbers, units and qualifications. Never invent facts.${extra}\n\n## Structure and headings\nFollow the structure and conventions of instrument and work instruction procedures. Lead with the purpose and next action. Use descriptive sentence-case headings.\n\n## Formatting, lists and tables\nUse native paragraph styles. Keep lists parallel. Use simple rectangular tables with descriptive headers. Preserve human comments and revisions.\n\n## Generalized examples\nUse placeholders for names and identifiers.\n\n${examples.map(([title, before, after], i) => `### Example ${i + 1}: ${title}\nBefore: ${before}\nAfter: ${after}`).join("\n\n")}\n`;
}
export function skillWarnings(
  content: string,
  samples: string[] = [],
): string[] {
  const warnings: string[] = [];
  if (new TextEncoder().encode(content).length > 12 * 1024)
    warnings.push(
      "Skill exceeds the 12 KiB budget; the complete approved text will still be sent",
    );
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(content))
    warnings.push(
      "Review possible email before approval; reusable examples must be generalized",
    );
  if (/\b(?:[A-Z]{2,6}[-_]\d{3,}|\d{6,})\b/.test(content))
    warnings.push(
      "Review possible identifier before approval; reusable examples must be generalized",
    );
  const words = content.split(/\s+/);
  if (
    samples.some((s) =>
      words.some(
        (_, i) =>
          i + 12 <= words.length &&
          s
            .split(/\s+/)
            .join(" ")
            .toLowerCase()
            .includes(
              words
                .slice(i, i + 12)
                .join(" ")
                .toLowerCase(),
            ),
      ),
    )
  )
    warnings.push(
      "Extended verbatim overlap with a reference sample; generalize before approval",
    );
  return warnings;
}
export async function sha256(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
/** Browser demo validation mirrors the native format; Rust remains authoritative in the desktop app. */
export async function validateDemoSkill(
  content: string,
  samples: string[] = [],
): Promise<ApprovedSkill> {
  const fail = (code: string, message: string): never => {
    throw { code, message };
  };
  if (new TextEncoder().encode(content).length > 256 * 1024)
    fail("skill_limit", "Skill exceeds 256 KiB; reduce it before activation");
  content = content.replace(/\r\n/g, "\n");
  if (!content.startsWith("---\n"))
    fail(
      "skill_frontmatter",
      "Start the skill with YAML front matter between --- lines",
    );
  const close = content.indexOf("\n---\n", 4);
  if (close < 0)
    fail("skill_frontmatter", "Close the YAML front matter with ---");
  const metadata: Record<string, string> = {};
  for (const line of content.slice(4, close).split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    const key = line.slice(0, colon);
    let value = line.slice(colon + 1).trim();
    if (
      colon < 0 ||
      ![
        "name",
        "description",
        "schema_version",
        "language",
        "audience",
      ].includes(key) ||
      key in metadata
    )
      fail("skill_frontmatter", "Use unique supported front-matter keys");
    try {
      if (value.startsWith('"')) value = JSON.parse(value);
      else if (value.startsWith("'") && value.endsWith("'"))
        value = value.slice(1, -1).replace(/''/g, "'");
      else if (/^[\[\{&*!|>]/.test(value) || value.includes(" #"))
        fail("skill_frontmatter", "Use plain or quoted scalar values");
    } catch {
      fail("skill_frontmatter", "Invalid quoted front-matter scalar");
    }
    if (!value || new TextEncoder().encode(value).length > 1024)
      fail(
        "skill_frontmatter",
        "Front-matter values must be nonempty, up to 1024 bytes",
      );
    metadata[key] = value;
  }
  if (
    Object.keys(metadata).length !== 5 ||
    metadata.name !== "writing-formatting" ||
    metadata.schema_version !== "1"
  )
    fail(
      "skill_frontmatter",
      "Require name: writing-formatting, schema_version: 1, description, language and audience",
    );
  const lines = content.slice(close + 5).split("\n");
  for (const section of skillSections) {
    const positions = lines.flatMap((line, i) =>
      line.trimEnd() === `## ${section}` ? [i] : [],
    );
    if (positions.length !== 1)
      fail("skill_sections", `Require one section: ## ${section}`);
    const start = positions[0] + 1;
    let end = lines.findIndex(
      (line, i) => i >= start && line.startsWith("## "),
    );
    if (end < 0) end = lines.length;
    if (!lines.slice(start, end).some((line) => line.trim()))
      fail("skill_sections", `Add rules or examples under ## ${section}`);
  }
  return {
    content,
    metadata,
    skillHash: await sha256(new TextEncoder().encode(content)),
    warnings: skillWarnings(content, samples),
  };
}
