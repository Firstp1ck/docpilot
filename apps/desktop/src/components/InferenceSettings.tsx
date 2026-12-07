import { useEffect, useState } from "react";
import { api, message, type PiLogin, type PiModels, type Provider } from "../api";
import { modelOptions } from "../model-options";
import { thinkingEfforts, usePreferences } from "../preferences";

export function InferenceSettings({
  provider,
  logins,
}: {
  provider: Provider;
  /** Pi's checked logins; models of a provider without an active login are marked unavailable. */
  logins?: PiLogin[] | null;
}) {
  const { t, inference, setInference } = usePreferences();
  const [customModels, setCustomModels] = useState<Record<string, boolean>>({});
  const [piModels, setPiModels] = useState<PiModels | null>(null);
  const [piError, setPiError] = useState<string | null>(null);
  useEffect(() => {
    if (provider !== "pi") return;
    let current = true;
    api
      .call("get_pi_models")
      .then((models) => {
        if (!current) return;
        setPiModels(models);
        setPiError(null);
      })
      .catch((error) => {
        if (!current) return;
        setPiModels(null);
        setPiError(message(error));
      });
    return () => {
      current = false;
    };
  }, [provider]);
  const configured = provider === "pi" ? piModels : null;
  // Pi model IDs start with the provider whose login they need; bare or fuzzy IDs stay unmarked.
  const unavailable = (model: string): string | null => {
    if (provider !== "pi" || !logins || !model.includes("/")) return null;
    const login = logins.find((l) => l.provider === model.split("/")[0]);
    if (login?.state === "ready") return null;
    return t(login?.state === "invalid" ? "app.loginInvalid" : "app.loginMissing");
  };
  const options = (
    configured?.models.length
      ? configured.models.map((id) => ({ id, label: id }))
      : modelOptions[provider]
  ).map((option) => {
    const reason = unavailable(option.id);
    return reason
      ? { ...option, label: t("app.modelUnavailable", { model: option.label, reason }), disabled: true }
      : { ...option, disabled: false };
  });
  const defaultReason = configured?.defaultModel ? unavailable(configured.defaultModel) : null;
  const defaultName = configured?.defaultModel
    ? t("app.providerDefaultNamed", { model: configured.defaultModel })
    : t("app.providerDefault");
  const defaultLabel = defaultReason
    ? t("app.modelUnavailable", { model: defaultName, reason: defaultReason })
    : defaultName;
  return (
    <section
      className="inference-settings"
      aria-label={t("app.inferenceSettings")}
    >
      <h2>{t("app.inferenceSettings")}</h2>
      <p id="model-help">{t("app.modelHint")}</p>
      {provider === "pi" && piError && (
        <p role="status">{t("app.piModelsError", { detail: piError })}</p>
      )}
      <div className="inference-profiles">
        {(["ai", "continuation"] as const).map((purpose) => {
          const profile = inference[provider][purpose];
          const key = `${provider}-${purpose}`;
          const custom =
            customModels[key] ||
            (!!profile.model && !options.some((option) => option.id === profile.model));
          return (
            <fieldset key={purpose}>
              <legend>
                {t(
                  purpose === "ai"
                    ? "app.inferenceAi"
                    : "app.inferenceContinuation",
                )}
              </legend>
              <label>
                {t("app.model")}
                <select
                  value={custom ? "custom" : profile.model}
                  aria-describedby="model-help"
                  onChange={(e) => {
                    const custom = e.target.value === "custom";
                    setCustomModels((old) => ({ ...old, [key]: custom }));
                    if (!custom) {
                      setInference(provider, purpose, { ...profile, model: e.target.value });
                    }
                  }}
                >
                  <option value="">{defaultLabel}</option>
                  {options.map((option) => (
                    <option key={option.id} value={option.id} disabled={option.disabled}>
                      {option.label}
                    </option>
                  ))}
                  <option value="custom">{t("app.customModel")}</option>
                </select>
              </label>
              {custom && (
                <label>
                  {t("app.customModelId")}
                  <input
                    value={profile.model}
                    maxLength={128}
                    placeholder={t("app.providerDefault")}
                    aria-describedby="model-help"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) =>
                      setInference(provider, purpose, { ...profile, model: e.target.value })
                    }
                  />
                </label>
              )}
              <label>
                {t("app.effort")}
                <select
                  value={profile.thinkingEffort}
                  aria-describedby="effort-help"
                  onChange={(e) =>
                    setInference(provider, purpose, {
                      ...profile,
                      thinkingEffort: e.target
                        .value as typeof profile.thinkingEffort,
                    })
                  }
                >
                  <option value="">{t("app.providerDefault")}</option>
                  {thinkingEfforts.map((effort) => (
                    <option key={effort} value={effort}>
                      {t(`app.effort.${effort}`)}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
          );
        })}
      </div>
      <p id="effort-help">{t("app.effortHint")}</p>
    </section>
  );
}
