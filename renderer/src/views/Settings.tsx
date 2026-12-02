import { Check, Loader2 } from "lucide-react";
import { cloneElement, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { gaik, type EngineState, type SettingsView } from "../bridge";
import { Button, ViewHeader, cx, inputClass } from "../ui";

const SAVED = "Saved. Leave blank to keep it.";
type Secret = "azureApiKey" | "openaiApiKey" | "extraEnv";

export function Settings({ engine }: { engine: EngineState }) {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [form, setForm] = useState({
    provider: "azure",
    azureEndpoint: "",
    azureApiVersion: "",
    model: "",
    azureApiKey: "",
    openaiApiKey: "",
    extraEnv: "",
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [clear, setClear] = useState<Secret[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ state: "idle" | "running" | "ok" | "bad"; text?: string }>({ state: "idle" });
  const [info, setInfo] = useState<{ version: string; dataFolder: string } | null>(null);

  const fill = (s: SettingsView) => {
    setSettings(s);
    setForm((f) => ({
      ...f,
      provider: s.provider,
      azureEndpoint: s.azureEndpoint,
      azureApiVersion: s.azureApiVersion,
      model: s.model,
      azureApiKey: "",
      openaiApiKey: "",
      extraEnv: "",
    }));
  };

  useEffect(() => {
    gaik.settings.get().then(fill);
    gaik.app.info().then(setInfo);
  }, []);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(null);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(null);
    setTest({ state: "idle" });
    // Only keys of the chosen provider are removed: a hidden field keeps its key.
    const shown: Secret[] = ["extraEnv", form.provider === "openai" ? "openaiApiKey" : "azureApiKey"];
    const result = await gaik.settings.save({ ...form, clear: clear.filter((c) => shown.includes(c)) });
    setSaving(false);
    if (result.ok && result.settings) {
      fill(result.settings);
      setClear([]);
      setSaved(result.restarting ? "Saved. The engine restarts with it." : "Saved. The engine uses it once installed.");
    } else setError(result.error ?? "Could not save the settings.");
  };

  /** A saved secret can be removed: the field then stays empty until the form is saved. */
  const removable = (name: Secret, isSet: boolean) =>
    isSet && (
      <button
        type="button"
        className="press text-xs text-muted hover:text-ink"
        onClick={() => {
          setSaved(null);
          setClear((c) => (c.includes(name) ? c.filter((x) => x !== name) : [...c, name]));
        }}
      >
        {clear.includes(name) ? "Keep" : "Remove"}
      </button>
    );
  const secretProps = (name: Secret, isSet: boolean, saved = SAVED, empty?: string) => ({
    value: clear.includes(name) ? "" : form[name],
    onChange: set(name),
    disabled: clear.includes(name),
    placeholder: clear.includes(name) ? "Removed when you save" : isSet ? saved : empty,
  });

  const runTest = async () => {
    setTest({ state: "running" });
    const answer = await gaik.api<{ model: string }>("/test-model");
    setTest(
      answer.ok
        ? { state: "ok", text: `${answer.data.model} answered.` }
        : { state: "bad", text: answer.error },
    );
  };

  if (!settings) return <ViewHeader title="Settings" />;
  const azure = form.provider === "azure";
  const health = engine.health;

  return (
    <>
      <ViewHeader title="Settings" />
      <div className="scroll min-h-0 flex-1 px-5 pb-8">
        <div className="mx-auto grid max-w-2xl gap-4">
          <form onSubmit={save} className="grid gap-4 rounded-lg border border-line bg-panel p-5">
            <div>
              <h2 className="text-[15px] font-semibold">Model</h2>
              <p className="mt-1 text-muted">
                GAIK Desktop calls the model with your own key. The key is encrypted with this computer's secure
                storage and sent only to the provider you choose.
              </p>
              {settings.fromEnvironment && (
                <p className="mt-2 text-muted">
                  Started with GAIK_DESKTOP_USE_ENV=1: the engine uses the model variables of the shell, not this form.
                </p>
              )}
            </div>
            <Field label="Provider">
              <select value={form.provider} onChange={set("provider")} className={inputClass}>
                <option value="azure">Azure OpenAI</option>
                <option value="openai">OpenAI</option>
              </select>
            </Field>
            {azure ? (
              <>
                <Field label="Endpoint">
                  <input
                    value={form.azureEndpoint}
                    onChange={set("azureEndpoint")}
                    placeholder="https://<resource>.openai.azure.com/"
                    className={inputClass}
                  />
                </Field>
                <Field label="API key" action={removable("azureApiKey", settings.azureApiKeySet)}>
                  <input
                    type="password"
                    autoComplete="off"
                    {...secretProps("azureApiKey", settings.azureApiKeySet)}
                    className={inputClass}
                  />
                </Field>
                <Field label="API version">
                  <input value={form.azureApiVersion} onChange={set("azureApiVersion")} placeholder="latest" className={inputClass} />
                </Field>
              </>
            ) : (
              <Field label="API key" action={removable("openaiApiKey", settings.openaiApiKeySet)}>
                <input
                  type="password"
                  autoComplete="off"
                  {...secretProps("openaiApiKey", settings.openaiApiKeySet)}
                  className={inputClass}
                />
              </Field>
            )}
            <Field label={azure ? "Deployment" : "Model"}>
              <input value={form.model} onChange={set("model")} placeholder="gpt-6-luna" className={inputClass} />
            </Field>
            <Field
              label="Other environment variables (optional)"
              action={removable("extraEnv", settings.extraEnvSet)}
            >
              <textarea
                rows={3}
                spellCheck={false}
                {...secretProps(
                  "extraEnv",
                  settings.extraEnvSet,
                  "Saved. Leave blank to keep it, or type KEY=VALUE lines to replace it.",
                  "One KEY=VALUE per line, for example\nLLM_PROVIDER=aitta\nAITTA_API_KEY=…",
                )}
                className={`${inputClass} resize-y font-mono text-xs`}
              />
            </Field>
            {error && <p className="selectable text-danger">{error}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? "Saving…" : engine.phase === "installing" ? "Save" : "Save and restart engine"}
              </Button>
              <Button onClick={runTest} disabled={engine.phase !== "ready" || !health?.configured || test.state === "running"}>
                Test connection
              </Button>
              {saved && !test.text && test.state !== "running" && (
                <span className="rise flex items-center gap-1 text-muted" role="status">
                  <Check className="size-4 text-ok" />
                  {saved}
                </span>
              )}
              {test.state === "running" && <Loader2 className="spin size-4 text-accent" />}
              {test.text && (
                <span className={cx("rise selectable flex items-center gap-1", test.state === "ok" ? "text-ok" : "text-danger")}>
                  {test.state === "ok" && <Check className="size-4" />}
                  {test.text}
                </span>
              )}
            </div>
          </form>

          <section className="rounded-lg border border-line bg-panel p-5">
            <h2 className="text-[15px] font-semibold">Engine</h2>
            <dl className="selectable mt-3 grid grid-cols-[9rem_1fr] gap-y-1.5">
              <dt className="text-muted">Status</dt>
              <dd className={engine.phase === "error" ? "text-danger" : undefined}>
                {engine.phase === "ready"
                  ? "Running"
                  : engine.phase === "error"
                    ? engine.error
                    : engine.phase === "installing"
                      ? "Installing"
                      : "Starting"}
              </dd>
              <dt className="text-muted">GAIK toolkit</dt>
              <dd>{health ? health.gaik : "—"}</dd>
              <dt className="text-muted">Model</dt>
              <dd>{health?.configured ? `${health.model} (${health.provider})` : "No model key"}</dd>
              <dt className="text-muted">App version</dt>
              <dd>{info?.version}</dd>
              <dt className="text-muted">Data folder</dt>
              <dd className="break-all">{info?.dataFolder}</dd>
            </dl>
            <div className="mt-4 flex gap-2">
              <Button onClick={() => gaik.engine.restart()}>Restart engine</Button>
              <Button onClick={() => gaik.app.openLogs()}>Open log folder</Button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

/** A label, an optional action beside it (kept outside the label), and one input. */
function Field({ label, action, children }: { label: string; action?: ReactNode; children: React.ReactElement<{ id?: string }> }) {
  const id = useId();
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {action}
      </div>
      {cloneElement(children, { id })}
    </div>
  );
}
