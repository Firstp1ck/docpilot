import { useState, type FormEvent } from "react";
import {
  defaultPromptTemplates,
  resolvePromptTemplate,
  usePreferences,
  type PromptTemplate,
  type PromptTemplateMode,
} from "../preferences";
import { IconEdit, IconTrash } from "./icons";

const modes: PromptTemplateMode[] = ["edit", "formatting", "chat"];

export function PromptTemplatesPanel() {
  const { promptTemplates, setPromptTemplates, t } = usePreferences();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<PromptTemplateMode>("edit");
  const [prompt, setPrompt] = useState("");
  const [formError, setFormError] = useState("");

  const [editingId, setEditingId] = useState<string>();
  const [editName, setEditName] = useState("");
  const [editMode, setEditMode] = useState<PromptTemplateMode>("edit");
  const [editPrompt, setEditPrompt] = useState("");
  const [editError, setEditError] = useState("");

  const hasDefault = promptTemplates.some(
    (item) => item.id === "builtin-format-headings-lists",
  );

  function handleAdd(e: FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    const cleanPrompt = prompt.trim();
    if (!cleanName || !cleanPrompt) {
      setFormError(t("templates.validation"));
      return;
    }
    setPromptTemplates((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        name: cleanName,
        prompt: cleanPrompt,
        mode,
      },
    ]);
    setName("");
    setPrompt("");
    setMode("edit");
    setFormError("");
  }

  function startEdit(template: PromptTemplate) {
    const resolved = resolvePromptTemplate(template, t);
    setEditingId(template.id);
    setEditName(resolved.name);
    setEditMode(template.mode);
    setEditPrompt(resolved.prompt);
    setEditError("");
  }

  function saveEdit(id: string) {
    const cleanName = editName.trim();
    const cleanPrompt = editPrompt.trim();
    if (!cleanName || !cleanPrompt) {
      setEditError(t("templates.validation"));
      return;
    }
    setPromptTemplates((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              id: item.id,
              name: cleanName,
              prompt: cleanPrompt,
              mode: editMode,
            }
          : item,
      ),
    );
    setEditingId(undefined);
    setEditError("");
  }

  function removeTemplate(id: string) {
    setPromptTemplates((prev) => prev.filter((item) => item.id !== id));
    if (editingId === id) {
      setEditingId(undefined);
      setEditError("");
    }
  }

  function restoreDefault() {
    setPromptTemplates((prev) =>
      prev.some((item) => item.id === "builtin-format-headings-lists")
        ? prev
        : [...defaultPromptTemplates(), ...prev],
    );
  }

  return (
    <div className="templates-panel">
      <div className="templates-intro">
        <h2>{t("templates.heading")}</h2>
        <p className="muted">{t("templates.desc")}</p>
      </div>

      <form className="templates-form" onSubmit={handleAdd}>
        <div className="templates-form-row">
          <label className="templates-field-name">
            {t("templates.name")}
            <input
              type="text"
              aria-label={t("templates.name")}
              value={name}
              maxLength={120}
              placeholder={t("templates.namePlaceholder")}
              onChange={(e) => {
                setName(e.target.value);
                if (formError) setFormError("");
              }}
            />
          </label>
          <label className="templates-field-mode">
            {t("templates.mode")}
            <select
              aria-label={t("templates.mode")}
              value={mode}
              onChange={(e) => setMode(e.target.value as PromptTemplateMode)}
            >
              {modes.map((m) => (
                <option key={m} value={m}>
                  {t(`templates.mode.${m}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          {t("templates.prompt")}
          <textarea
            aria-label={t("templates.prompt")}
            value={prompt}
            maxLength={4000}
            rows={3}
            placeholder={t("templates.promptPlaceholder")}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (formError) setFormError("");
            }}
          />
        </label>
        {formError && (
          <div className="feedback error" role="alert">
            {formError}
          </div>
        )}
        <div className="templates-form-actions">
          <button type="submit" disabled={!name.trim() || !prompt.trim()}>
            {t("templates.add")}
          </button>
          {!hasDefault && (
            <button
              type="button"
              className="secondary"
              onClick={restoreDefault}
            >
              {t("templates.restoreDefault")}
            </button>
          )}
        </div>
      </form>

      <div className="templates-list">
        {promptTemplates.length === 0 ? (
          <div className="templates-empty">
            <p className="muted">{t("templates.empty")}</p>
            <button
              type="button"
              className="secondary"
              onClick={restoreDefault}
            >
              {t("templates.restoreDefault")}
            </button>
          </div>
        ) : (
          promptTemplates.map((template) => {
            const resolved = resolvePromptTemplate(template, t);
            const isEditing = editingId === template.id;
            return (
              <article className="template-card" key={template.id}>
                {isEditing ? (
                  <div className="template-card-edit">
                    <div className="templates-form-row">
                      <label className="templates-field-name">
                        {t("templates.name")}
                        <input
                          type="text"
                          aria-label={t("templates.name")}
                          value={editName}
                          maxLength={120}
                          onChange={(e) => {
                            setEditName(e.target.value);
                            if (editError) setEditError("");
                          }}
                        />
                      </label>
                      <label className="templates-field-mode">
                        {t("templates.mode")}
                        <select
                          aria-label={t("templates.mode")}
                          value={editMode}
                          onChange={(e) =>
                            setEditMode(e.target.value as PromptTemplateMode)
                          }
                        >
                          {modes.map((m) => (
                            <option key={m} value={m}>
                              {t(`templates.mode.${m}`)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label>
                      {t("templates.prompt")}
                      <textarea
                        aria-label={t("templates.prompt")}
                        value={editPrompt}
                        maxLength={4000}
                        rows={3}
                        onChange={(e) => {
                          setEditPrompt(e.target.value);
                          if (editError) setEditError("");
                        }}
                      />
                    </label>
                    {editError && (
                      <div className="feedback error" role="alert">
                        {editError}
                      </div>
                    )}
                    <div className="templates-form-actions">
                      <button
                        type="button"
                        className="small"
                        onClick={() => saveEdit(template.id)}
                      >
                        {t("templates.save")}
                      </button>
                      <button
                        type="button"
                        className="secondary small"
                        onClick={() => {
                          setEditingId(undefined);
                          setEditError("");
                        }}
                      >
                        {t("editor.cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="template-card-head">
                      <div className="template-card-title">
                        <strong>{resolved.name}</strong>
                        <span className="badge">
                          {t(`templates.mode.${template.mode}`)}
                        </span>
                      </div>
                      <div className="template-card-actions">
                        <button
                          type="button"
                          className="bar-button icon-button"
                          aria-label={`${t("templates.edit")}: ${resolved.name}`}
                          title={t("templates.edit")}
                          onClick={() => startEdit(template)}
                        >
                          <IconEdit />
                        </button>
                        <button
                          type="button"
                          className="bar-button icon-button"
                          aria-label={`${t("templates.delete")}: ${resolved.name}`}
                          title={t("templates.delete")}
                          onClick={() => removeTemplate(template.id)}
                        >
                          <IconTrash />
                        </button>
                      </div>
                    </div>
                    <p className="template-card-prompt">{resolved.prompt}</p>
                  </>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}
