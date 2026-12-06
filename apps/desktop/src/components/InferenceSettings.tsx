import { type Provider } from "../api";
import { thinkingEfforts, usePreferences } from "../preferences";

export function InferenceSettings({ provider }: { provider: Provider }) {
  const { t, inference, setInference } = usePreferences();
  return (
    <section
      className="inference-settings"
      aria-label={t("app.inferenceSettings")}
    >
      <h2>{t("app.inferenceSettings")}</h2>
      <p id="model-help">{t("app.modelHint")}</p>
      <div className="inference-profiles">
        {(["ai", "continuation"] as const).map((purpose) => {
          const profile = inference[provider][purpose];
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
                <input
                  value={profile.model}
                  maxLength={128}
                  placeholder={t("app.providerDefault")}
                  aria-describedby="model-help"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) =>
                    setInference(provider, purpose, {
                      ...profile,
                      model: e.target.value,
                    })
                  }
                />
              </label>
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
