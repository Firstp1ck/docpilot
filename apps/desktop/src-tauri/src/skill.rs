use crate::{
    error::{Error, Result},
    storage::{atomic_write, hash, private_dir},
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf};

const SECTIONS: [&str; 4] = [
    "Voice and terminology",
    "Structure and headings",
    "Formatting, lists and tables",
    "Generalized examples",
];
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovedSkill {
    pub content: String,
    pub skill_hash: String,
    pub metadata: BTreeMap<String, String>,
    pub warnings: Vec<String>,
    /// The user's optional system prompt sent alongside this skill. It is not part of the
    /// approved text or `skill_hash`: the user writes and changes it without an approval step.
    #[serde(skip)]
    pub system_prompt: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillState {
    pub active: Option<ApprovedSkill>,
    pub can_rollback: bool,
    pub system_prompt: Option<String>,
}

pub const SYSTEM_PROMPT_LIMIT: usize = 32 * 1024;

/// Normalizes a system prompt for storage and requests. Blank text means no system prompt.
pub fn normalize_system_prompt(text: &str) -> Result<Option<String>> {
    let text = text.replace("\r\n", "\n");
    let text = text.trim();
    if text.len() > SYSTEM_PROMPT_LIMIT {
        return Err(Error::new(
            "system_prompt_limit",
            "System prompt exceeds 32 KiB; shorten it before saving",
        ));
    }
    if text
        .chars()
        .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err(Error::new(
            "system_prompt",
            "System prompt contains control characters other than line breaks and tabs",
        ));
    }
    Ok((!text.is_empty()).then(|| text.to_owned()))
}

pub fn validate(content: &str, samples: &[String]) -> Result<ApprovedSkill> {
    if content.len() > 256 * 1024 {
        return Err(Error::new(
            "skill_limit",
            "Skill exceeds 256 KiB; reduce it before activation",
        ));
    }
    let normalized = content.replace("\r\n", "\n");
    let rest = normalized.strip_prefix("---\n").ok_or_else(|| {
        Error::new(
            "skill_frontmatter",
            "Start the skill with YAML front matter between --- lines",
        )
    })?;
    let (front, body) = rest
        .split_once("\n---\n")
        .ok_or_else(|| Error::new("skill_frontmatter", "Close the YAML front matter with ---"))?;
    let mut metadata = BTreeMap::new();
    for line in front.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = line.split_once(':').ok_or_else(|| {
            Error::new(
                "skill_frontmatter",
                "Use one scalar key: value per YAML front-matter line",
            )
        })?;
        if ![
            "name",
            "description",
            "schema_version",
            "language",
            "audience",
        ]
        .contains(&key)
        {
            return Err(Error::new(
                "skill_frontmatter",
                format!("Unsupported front-matter key: {key}"),
            ));
        }
        let value = value.trim();
        let value = if value.starts_with('"') {
            serde_json::from_str::<String>(value).map_err(|_| {
                Error::new("skill_frontmatter", "Invalid quoted front-matter scalar")
            })?
        } else if value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2 {
            value[1..value.len() - 1].replace("''", "'")
        } else {
            if value.starts_with(['[', '{', '&', '*', '!', '|', '>']) || value.contains(" #") {
                return Err(Error::new(
                    "skill_frontmatter",
                    "Use plain or quoted YAML scalar values; mappings, tags and aliases are unsupported",
                ));
            }
            value.into()
        };
        if value.is_empty()
            || value.len() > 1024
            || metadata.insert(key.to_string(), value).is_some()
        {
            return Err(Error::new(
                "skill_frontmatter",
                "Front-matter values must be nonempty and unique (up to 1024 bytes)",
            ));
        }
    }
    if metadata.len() != 5
        || metadata.get("schema_version").map(String::as_str) != Some("1")
        || metadata.get("name").map(String::as_str) != Some("writing-formatting")
    {
        return Err(Error::new(
            "skill_frontmatter",
            "Require name: writing-formatting, schema_version: 1, description, language and audience",
        ));
    }
    for section in SECTIONS {
        let marker = format!("## {section}");
        let lines: Vec<_> = body.lines().collect();
        let indexes: Vec<_> = lines
            .iter()
            .enumerate()
            .filter(|(_, line)| line.trim_end() == marker)
            .map(|(i, _)| i)
            .collect();
        if indexes.len() != 1 {
            return Err(Error::new(
                "skill_sections",
                format!("Require one section: {marker}"),
            ));
        }
        if !lines[indexes[0] + 1..]
            .iter()
            .take_while(|l| !l.starts_with("## "))
            .any(|l| !l.trim().is_empty())
        {
            return Err(Error::new(
                "skill_sections",
                format!("Add rules or examples under {marker}"),
            ));
        }
    }
    let mut warnings = vec![];
    if normalized.len() > 12 * 1024 {
        warnings.push(
            "Skill exceeds the 12 KiB budget; the complete approved text will still be sent".into(),
        );
    }
    for (label, pattern) in [
        ("email", r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"),
        ("identifier", r"\b(?:[A-Z]{2,6}[-_]\d{3,}|\d{6,})\b"),
        (
            "possible personal name",
            r"\b[A-Z][a-z]{2,} [A-Z][a-z]{2,}\b",
        ),
    ] {
        let re = Regex::new(pattern).map_err(|e| Error::new("skill_detector", e.to_string()))?;
        if re.is_match(&normalized)
            && (label != "possible personal name"
                || samples
                    .iter()
                    .any(|s| re.find_iter(s).any(|m| normalized.contains(m.as_str()))))
        {
            warnings.push(format!(
                "Review possible {label} before approval; reusable examples must be generalized"
            ));
        }
    }
    let words: Vec<_> = normalized.split_whitespace().collect();
    for sample in samples {
        let source = sample
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .to_lowercase();
        if words
            .windows(12)
            .any(|w| source.contains(&w.join(" ").to_lowercase()))
        {
            warnings.push(
                "Extended verbatim overlap with a reference sample; generalize before approval"
                    .into(),
            );
            break;
        }
    }
    Ok(ApprovedSkill {
        skill_hash: hash(normalized.as_bytes()),
        content: normalized,
        metadata,
        warnings,
        system_prompt: None,
    })
}

pub struct Skills {
    dir: PathBuf,
}
impl Skills {
    pub fn new(root: PathBuf) -> Result<Self> {
        let dir = root.join("skills/writing-formatting");
        private_dir(&dir)?;
        Ok(Self { dir })
    }
    pub fn state(&self) -> Result<SkillState> {
        Ok(SkillState {
            active: self.active()?,
            can_rollback: self.dir.join("previous.md").is_file(),
            system_prompt: self.system_prompt()?,
        })
    }
    /// The active approved skill with the current system prompt attached, ready for requests.
    pub fn active(&self) -> Result<Option<ApprovedSkill>> {
        let path = self.dir.join("SKILL.md");
        if !path.exists() {
            return Ok(None);
        }
        let mut skill = validate(&fs::read_to_string(path)?, &[])?;
        skill.system_prompt = self.system_prompt()?;
        Ok(Some(skill))
    }
    pub fn system_prompt(&self) -> Result<Option<String>> {
        match fs::read_to_string(self.dir.join("system-prompt.md")) {
            Ok(text) => normalize_system_prompt(&text),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
    /// Saves the system prompt, or removes it when the text is blank. Returns the stored value.
    pub fn set_system_prompt(&self, text: &str) -> Result<Option<String>> {
        let path = self.dir.join("system-prompt.md");
        let next = normalize_system_prompt(text)?;
        match &next {
            Some(text) => atomic_write(&path, text.as_bytes())?,
            None => match fs::remove_file(&path) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    return Err(error.into());
                }
                _ => {}
            },
        }
        Ok(next)
    }
    pub fn activate(&self, content: &str, samples: &[String]) -> Result<ApprovedSkill> {
        let next = validate(content, samples)?;
        if let Some(previous) = self.active()? {
            if previous.skill_hash == next.skill_hash {
                return Ok(previous);
            }
            atomic_write(&self.dir.join("previous.md"), previous.content.as_bytes())?;
        }
        atomic_write(&self.dir.join("SKILL.md"), next.content.as_bytes())?;
        Ok(next)
    }
    pub fn rollback(&self) -> Result<ApprovedSkill> {
        let previous = fs::read_to_string(self.dir.join("previous.md"))?;
        self.activate(&previous, &[])
    }
}
