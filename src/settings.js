// Model settings: stored in the user-data folder, secrets encrypted with the
// operating system's keychain through Electron's safeStorage.
const fs = require("node:fs");
const path = require("node:path");

const PLAIN_FIELDS = ["provider", "azureEndpoint", "azureApiVersion", "model"];
const SECRET_FIELDS = ["azureApiKey", "openaiApiKey", "extraEnv"];

// Variables that decide which programs and modules the engine runs are not
// accepted from the settings page.
const BLOCKED_ENV =
  /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|TEMP|TMP|LD_\w+|DYLD_\w+|PYTHON\w*|GAIK_DESKTOP_\w*|NODE_\w*|ELECTRON_\w*|UV_\w*)$/i;

/** Parses KEY=VALUE lines; blank lines, # comments and blocked names are skipped. */
function parseEnvLines(text) {
  const env = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || BLOCKED_ENV.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

/** The environment variables gaik reads its provider and model from. */
function settingsToEnv(settings) {
  const env = {};
  const s = settings || {};
  if (s.provider === "openai") {
    env.LLM_PROVIDER = "openai";
    if (s.openaiApiKey) env.OPENAI_API_KEY = s.openaiApiKey;
    if (s.model) env.OPENAI_MODEL = s.model;
  } else {
    env.LLM_PROVIDER = "azure";
    if (s.azureApiKey) env.AZURE_API_KEY = s.azureApiKey;
    if (s.azureEndpoint) env.AZURE_ENDPOINT = s.azureEndpoint;
    env.AZURE_API_VERSION = s.azureApiVersion || "latest";
    if (s.model) env.AZURE_DEPLOYMENT = s.model;
  }
  // Extra lines win, so anything above can be overridden by hand.
  return { ...env, ...parseEnvLines(s.extraEnv) };
}

// The variables gaik picks its provider, model and keys from.
const MODEL_ENV =
  /^(LLM_\w+|AZURE_\w+|OPENAI_\w+|ANTHROPIC_\w+|GEMINI_\w+|GOOGLE_\w+|AITTA_\w+|LITELLM_\w+|EMBEDDING_MODEL)$/i;

/** The environment without gaik's model variables, so the shell's keys are not used by accident. */
function withoutModelVars(env) {
  return Object.fromEntries(Object.entries(env || {}).filter(([key]) => !MODEL_ENV.test(key)));
}

/** Values of the variables that hold a key, token or password, longest first. */
function secretValues(env) {
  return Object.entries(env || {})
    .filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key) && String(value ?? "").length >= 8)
    .map(([, value]) => String(value))
    .sort((a, b) => b.length - a.length);
}

/** Replaces every secret in a line of text, and the user and password in an address. */
function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets || []) out = out.split(secret).join("[hidden]");
  return out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[hidden]@");
}

function isConfigured(settings) {
  const s = settings || {};
  if (s.provider === "openai") return Boolean(s.openaiApiKey);
  return Boolean(s.azureApiKey && s.azureEndpoint);
}

/** What the settings page may see: plain fields, and whether each secret is set. */
function publicView(settings) {
  const s = settings || {};
  const view = { provider: s.provider || "azure" };
  for (const f of PLAIN_FIELDS) if (f !== "provider") view[f] = s[f] || "";
  for (const f of SECRET_FIELDS) view[`${f}Set`] = Boolean(s[f]);
  return view;
}

/** A blank secret in the form keeps the stored one; `clear` removes those named. */
function mergeForm(current, form) {
  const next = { ...(current || {}) };
  for (const f of PLAIN_FIELDS) {
    if (typeof form[f] === "string") next[f] = form[f].trim();
  }
  for (const f of SECRET_FIELDS) {
    if (typeof form[f] === "string" && form[f].trim()) next[f] = form[f].trim();
  }
  for (const f of form.clear || []) {
    if (SECRET_FIELDS.includes(f)) delete next[f];
  }
  if (next.provider !== "openai") next.provider = "azure";
  return next;
}

function createStore(file, safeStorage) {
  function load() {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return {};
    }
    const settings = { ...(raw.plain || {}) };
    if (raw.secrets && safeStorage.isEncryptionAvailable()) {
      try {
        Object.assign(
          settings,
          JSON.parse(safeStorage.decryptString(Buffer.from(raw.secrets, "base64"))),
        );
      } catch {
        // Unreadable secrets (another user profile, a reset keychain): ask again.
      }
    }
    return settings;
  }

  function save(settings) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error(
        "The operating system's secure storage is not available, so keys cannot be saved.",
      );
    }
    const plain = {};
    const secrets = {};
    for (const f of PLAIN_FIELDS) if (settings[f]) plain[f] = settings[f];
    for (const f of SECRET_FIELDS) if (settings[f]) secrets[f] = settings[f];
    const body = {
      plain,
      secrets: safeStorage.encryptString(JSON.stringify(secrets)).toString("base64"),
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body, null, 2));
  }

  return { load, save };
}

module.exports = {
  parseEnvLines,
  settingsToEnv,
  withoutModelVars,
  secretValues,
  redact,
  isConfigured,
  publicView,
  mergeForm,
  createStore,
};
