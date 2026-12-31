//! The AI connection, as this desktop app keeps its half of it.
//!
//! THE CONNECTION CHANGES INSIDE OPENBOT, WITH NO RESTART. OpenBot's server keeps the connection
//! and every engine reaches models through the server's model gateway with a token this app mints
//! (`GATEWAY_TOKEN`), so no engine holds a provider key and a key changed in the app reaches every
//! Bot on its next request. What this app still does:
//!
//! - the plans, whose credentials it keeps (`Plan`). Neither picks the Bot, and neither runs
//!   anything of its own: every Bot runs on the engine the person picked, OpenBot's own unless they
//!   chose otherwise, and the server carries a plan's model calls through its model gateway, on the
//!   sign-in this app hands it in a file (`CHATGPT_SIGN_IN_FILE_ENV`, `CLAUDE_SIGN_IN_FILE_ENV`).
//!   Written at every Start and when somebody signs in in the app (`prepare`), and emptied when the
//!   plan is no longer the connection (`settle`), so no restart is needed;
//! - the picked Bot, which `settle` restarts alone when the new connection changes the wire it
//!   speaks;
//! - two non-secret settings the server imports from: which connection the setup window chose
//!   (`CONNECTION_ENV`) and when (`CHOSEN_AT_ENV`), so a newer choice made there wins over the one
//!   OpenBot keeps and an older one does not.
//!
//! And Settings' AI model row on an older server, read from what Start recorded beside the
//! installation (`saved_intent`): the kind of connection chosen, the model named with it, and for a
//! custom address, its host. Never a key, a token or a whole address.

use std::collections::BTreeMap;
use std::path::Path;

use crate::engine::Address;
use crate::env::{ModelCredential, PickedHarness};
use crate::problem::Problem;
use crate::saved_intent::{ModelIntent, SavedIntent};
use crate::stack::{Alone, Secrets};

/// What every engine proves itself to the server's model gateway with. Minted once per
/// installation (`crate::env::MINTED`) and kept in the credential store.
pub const GATEWAY_TOKEN: &str = "MODEL_GATEWAY_TOKEN";
/// Which connection the setup window chose, as `{"provider":"anthropic","login":"plan"}`.
pub const CONNECTION_ENV: &str = "OPENBOT_AI_CONNECTION";
/// When the setup window's AI screen last saved a choice, kept in [`CHOSEN_AT_FILE`].
pub const CHOSEN_AT_ENV: &str = "OPENBOT_AI_CONNECTION_CHOSEN_AT";
/// Where the picked harness's file is, for the server to read per run.
pub const PICKED_HARNESS_FILE_ENV: &str = "OPENBOT_PICKED_HARNESS_FILE";
/// Its own small file rather than a field of `SavedIntent`, which refuses fields it does not know:
/// an app from before this one would read a record carrying it as no record at all.
pub const CHOSEN_AT_FILE: &str = ".openbot-ai-chosen-at";
/// The connection last changed in the app ([`Settled`]).
pub const SETTLED_FILE: &str = ".openbot-ai-settled.json";
/// In the sign-in folder, which Compose already mounts into the server at `/openbot`.
pub const PICKED_HARNESS_FILE: &str = ".openbot/picked-harness.json";
/// The server's model gateway, by name on the Bots' network, as `OPENBOT_TOOL_URL` names it.
const GATEWAY: &str = "http://server:3001/api/model-provider";
/// The Claude plan's token, in the credential store.
const CLAUDE_PLAN_TOKEN: &str = "CLAUDE_CODE_OAUTH_TOKEN";

/**
Settings an earlier release wrote for a ChatGPT plan's own engine, which no release runs now: where
the server reached it, its image, and the plan store the managed Bot read. Every Start and every
change of connection writes them empty, so an installation updated from one of those releases
reaches nothing that is gone.
*/
pub const RETIRED_CHATGPT_PLAN_SETTINGS: [&str; 3] = [
    "CHATGPT_PLAN_HARNESS_URL",
    "CHATGPT_PLAN_IMAGE",
    "CHATGPT_AUTH_FILE",
];

/**
Settings an earlier release wrote for a Claude plan's own model service
(`crate::plan::RETIRED_CLAUDE_PLAN_SERVICE`), which no release runs now: where the server and the
Bots reached it, and its image. Every Start and every change of connection writes them empty.
*/
pub const RETIRED_CLAUDE_PLAN_SETTINGS: [&str; 2] =
    ["CLAUDE_PLAN_HARNESS_URL", "CLAUDE_PLAN_IMAGE"];

/// Where the server reads a ChatGPT plan's Sign in with ChatGPT record, as `.env` names it.
pub const CHATGPT_SIGN_IN_FILE_ENV: &str = "OPENBOT_CHATGPT_SIGN_IN_FILE";

/// Where the server reads a Claude plan's sign-in, as `.env` names it.
pub const CLAUDE_SIGN_IN_FILE_ENV: &str = "OPENBOT_CLAUDE_SIGN_IN_FILE";

/**
A Claude plan's sign-in, as this app hands it to the server: `{"version":1,"accessToken":"…"}`, in
the sign-in folder Compose mounts into the server at `/openbot`, readable by the person alone. `{}`
when the connection is not a Claude plan, so no token is left on disk for a later conversation to pick up.

The token is the one `claude setup-token` issues, which the credential store keeps; this file is
only how the server, in its container, is handed it. It is read on every model call, so a sign-in
made in the app reaches the server with no restart.
*/
pub const CLAUDE_SIGN_IN_FILE: &str = ".openbot/claude-plan-sign-in.json";

/// The gateway's addresses, which never change, for every Start.
pub fn gateway_settings() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("OPENBOT_MODEL_GATEWAY_URL".to_string(), GATEWAY.to_string()),
        (
            "MODEL_GATEWAY_OPENAI_URL".to_string(),
            format!("{GATEWAY}/v1"),
        ),
        (
            "MODEL_GATEWAY_ANTHROPIC_URL".to_string(),
            format!("{GATEWAY}/anthropic"),
        ),
    ])
}

/**
Hand the server a Claude plan's sign-in: `token` where the connection is a Claude plan, else
nothing (`{}`). See [`CLAUDE_SIGN_IN_FILE`].
*/
pub fn hand_over_claude_sign_in(root: &Path, token: Option<&str>) -> Result<(), Problem> {
    let failed = |error: std::io::Error| {
        Problem::with(
            "OpenBot couldn't save your Claude plan sign-in. Try again.",
            error.to_string(),
        )
    };
    let record = match token.map(str::trim).filter(|token| !token.is_empty()) {
        Some(token) => serde_json::json!({ "version": 1, "accessToken": token }),
        None => serde_json::json!({}),
    };
    let path = root.join(CLAUDE_SIGN_IN_FILE);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(failed)?;
    }
    crate::env::write_private_file(&path, format!("{record}\n").as_bytes()).map_err(failed)
}

/**
A Claude plan signed in to in the app: kept in the credential store, and, where the connection is
already the Claude plan (a sign-in again, after the plan refused the last one), handed to the server
at once, so its next model call uses it with no restart. Otherwise `prepare` hands it over when the
person connects the plan.

True when the connection is the Claude plan. A server that reads no hand-over file (native's, which
holds the sign-in in its own environment) must then be started again on the new token.
*/
pub fn signed_in_to_claude(root: &Path, token: &str) -> Result<bool, Problem> {
    crate::vault::remember(root, CLAUDE_PLAN_TOKEN, token)?;
    let current = SavedIntent::read(root).model == Some(ModelIntent::ClaudePlan);
    if current {
        hand_over_claude_sign_in(root, Some(token))?;
    }
    Ok(current)
}

/**
At Start: hand the server the sign-in of the connection Start runs on, where that is a Claude plan,
and nothing otherwise.

And keep the token in the vault, its one home now. An install from before the vault kept it only in
`.env`, which Start no longer writes it to and empties (`crate::env`, `compose`): without this, the
Start that empties `.env` would be the last one that could find the sign-in.
*/
pub fn hand_over_claude_sign_in_at_start(
    root: &Path,
    credential: &ModelCredential,
) -> Result<(), Problem> {
    let token = match credential {
        ModelCredential::ClaudePlan { token } => Some(token.as_str()),
        _ => None,
    };
    if let Some(token) = token {
        if !crate::vault::stored(root, CLAUDE_PLAN_TOKEN) {
            crate::vault::remember(root, CLAUDE_PLAN_TOKEN, token)?;
        }
    }
    hand_over_claude_sign_in(root, token)
}

/// A plan, signed in to in this app.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
pub enum Plan {
    #[serde(rename = "claude")]
    Claude,
    #[serde(rename = "chatgpt")]
    ChatGpt,
}

impl Plan {
    pub const ALL: [Plan; 2] = [Plan::Claude, Plan::ChatGpt];

    pub fn of(intent: ModelIntent) -> Option<Plan> {
        match intent {
            ModelIntent::ClaudePlan => Some(Plan::Claude),
            ModelIntent::ChatGptPlan => Some(Plan::ChatGpt),
            _ => None,
        }
    }
}

/// The connection a provider and a way in name, as the setup window records it. None for a pair
/// no screen offers.
pub fn intent_for(provider: &str, login: &str) -> Option<ModelIntent> {
    Some(match (provider, login) {
        ("openai", "api-key") => ModelIntent::OpenAiApiKey,
        ("anthropic", "api-key") => ModelIntent::AnthropicApiKey,
        ("anthropic", "plan") => ModelIntent::ClaudePlan,
        ("openai", "plan") => ModelIntent::ChatGptPlan,
        ("google", "oauth") => ModelIntent::GoogleOauth,
        ("xai", "oauth") => ModelIntent::XaiOauth,
        ("cloudflare", "oauth") => ModelIntent::CloudflareOauth,
        ("google" | "xai" | "trustedrouter" | "privatemode" | "openai-compatible", "endpoint") => {
            ModelIntent::CompatibleEndpoint
        }
        _ => return None,
    })
}

/// Which connection a credential is, for the server: provider and way in, and nothing else.
pub fn connection_setting(credential: &ModelCredential) -> Option<String> {
    let (provider, login) = match credential {
        ModelCredential::None => return None,
        ModelCredential::OpenAi { .. } => ("openai", "api-key"),
        ModelCredential::Anthropic { .. } => ("anthropic", "api-key"),
        ModelCredential::ClaudePlan { .. } => ("anthropic", "plan"),
        ModelCredential::ChatGptPlan { .. } => ("openai", "plan"),
        ModelCredential::ProviderOAuth { provider, .. } => match provider.as_str() {
            "google" => ("google", "oauth"),
            "cloudflare" => ("cloudflare", "oauth"),
            _ => ("xai", "oauth"),
        },
        ModelCredential::Compatible { base_url, .. } => (endpoint_provider(base_url), "endpoint"),
    };
    Some(named(provider, login))
}

/// A connection as [`CONNECTION_ENV`] names it, `{"provider":"anthropic","login":"plan"}`.
pub fn named(provider: &str, login: &str) -> String {
    serde_json::json!({ "provider": provider, "login": login }).to_string()
}

/// The named provider an address is, by its host, as the setup window's rows give them; any other
/// address is a compatible endpoint of the person's own.
fn endpoint_provider(base_url: &str) -> &'static str {
    let host = reqwest::Url::parse(base_url.trim())
        .ok()
        .and_then(|url| url.host_str().map(str::to_ascii_lowercase));
    match host.as_deref() {
        Some("generativelanguage.googleapis.com") => "google",
        Some("api.x.ai") => "xai",
        Some("api.trustedrouter.com") => "trustedrouter",
        Some("proxyless-api.privatemode.ai") => "privatemode",
        _ => "openai-compatible",
    }
}

/// Record that the setup window's AI screen saved a choice, now. That choice is the connection from
/// here on, so the one last changed in the app ([`Settled`]) no longer is.
pub fn record_chosen_at(root: &Path) -> std::io::Result<()> {
    let now = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .map_err(std::io::Error::other)?;
    crate::env::write_private_file(&root.join(CHOSEN_AT_FILE), format!("{now}\n").as_bytes())?;
    match std::fs::remove_file(root.join(SETTLED_FILE)) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/**
Whether a choice the setup window sends resumes the endpoint last set in the app ([`Settled`]):
saved, an endpoint, no address. That is the app's own choice, which the server keeps, so nothing new
was chosen and `record_chosen_at` must not run: it would drop the [`Settled`] Start resumes it by.
*/
pub fn resumes_kept_endpoint(
    root: &Path,
    provider: &str,
    login: &str,
    base_url: Option<&str>,
    saved: bool,
) -> bool {
    saved
        && login == "endpoint"
        && base_url.is_none_or(|address| address.trim().is_empty())
        && Settled::read(root).is_some_and(|kept| kept.names(provider, login))
}

/// When the setup window's AI screen last saved a choice, if it ever did.
pub fn chosen_at(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join(CHOSEN_AT_FILE)).ok()?;
    let at = text.trim();
    time::OffsetDateTime::parse(at, &time::format_description::well_known::Rfc3339)
        .ok()
        .map(|_| at.to_string())
}

/**
The connection last changed in the app, as the page settled it: provider, way in, the model named
with it and an address's host. Never a key, and never a whole address.

What lets Desktop's next Start carry on with a connection whose key OpenBot keeps and this app
never saw: the setup window resumes the recorded connection as a saved one, and Start then writes no
key for it (`Settled::kept`), so the server keeps the one it holds.
*/
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settled {
    pub provider: String,
    pub login: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub endpoint_host: Option<String>,
}

impl Settled {
    pub fn read(root: &Path) -> Option<Self> {
        serde_json::from_slice(&std::fs::read(root.join(SETTLED_FILE)).ok()?).ok()
    }

    fn write(&self, root: &Path) -> Result<(), Problem> {
        let bytes = serde_json::to_vec(self).map_err(|error| {
            Problem::with(
                "OpenBot couldn't record the new AI connection.",
                error.to_string(),
            )
        })?;
        crate::env::write_private_file(&root.join(SETTLED_FILE), &bytes).map_err(|error| {
            Problem::with(
                "OpenBot couldn't record the new AI connection.",
                error.to_string(),
            )
        })
    }

    /// Whether this is the connection a saved choice for `provider` by `login` names. Every
    /// address row resumes as the compatible endpoint, whichever named row it was.
    pub fn names(&self, provider: &str, login: &str) -> bool {
        intent_for(&self.provider, &self.login).is_some()
            && intent_for(&self.provider, &self.login) == intent_for(provider, login)
    }
}

/**
The settings Start writes that depend on the installation folder: when the setup window's AI screen
last saved a choice, and the files the server reads, at the paths the Compose file mounts.

`OPENBOT_MODEL_OAUTH_FILE` names where an xAI or Cloudflare sign-in is kept,
`OPENBOT_CHATGPT_SIGN_IN_FILE` where a ChatGPT plan's Sign in with ChatGPT record is, and
`OPENBOT_CLAUDE_SIGN_IN_FILE` where a Claude plan's sign-in is, whether or not one is the connection
now, so one made in the app reaches the server with no restart. Off its plan each holds nothing
(`crate::env::write_plan_store`, [`hand_over_claude_sign_in`]), and the server reads each only while
the connection is that plan.

The settings an earlier release wrote for a plan's own engine are written empty
(`RETIRED_CHATGPT_PLAN_SETTINGS`, `RETIRED_CLAUDE_PLAN_SETTINGS`).
*/
pub fn start_settings(root: &Path) -> BTreeMap<String, String> {
    let mut settings = connection_settings(root);
    for retired in RETIRED_CHATGPT_PLAN_SETTINGS
        .into_iter()
        .chain(RETIRED_CLAUDE_PLAN_SETTINGS)
    {
        settings.insert(retired.into(), String::new());
    }
    settings.insert(
        CHATGPT_SIGN_IN_FILE_ENV.into(),
        crate::env::CHATGPT_STORE_FILE.into(),
    );
    settings.insert(
        CLAUDE_SIGN_IN_FILE_ENV.into(),
        root.join(CLAUDE_SIGN_IN_FILE)
            .to_string_lossy()
            .into_owned(),
    );
    settings.insert(
        PICKED_HARNESS_FILE_ENV.into(),
        root.join(PICKED_HARNESS_FILE)
            .to_string_lossy()
            .into_owned(),
    );
    settings
}

/**
The settings every server Desktop starts is given, wherever it runs: when the setup window's AI
screen last saved a choice (so the server imports a newer one over the connection it keeps), and
where an xAI or Cloudflare sign-in is kept, so one made in the app reaches the server. Regular adds
the files only a container reads ([`start_settings`]).
*/
pub fn connection_settings(root: &Path) -> BTreeMap<String, String> {
    BTreeMap::from([
        (CHOSEN_AT_ENV.into(), chosen_at(root).unwrap_or_default()),
        (
            "OPENBOT_MODEL_OAUTH_FILE".into(),
            root.join(crate::provider_oauth::FILE)
                .to_string_lossy()
                .into_owned(),
        ),
    ])
}

/// The picked harness as the server reads it per run, from `settings` as `.env` has them.
#[derive(Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedHarnessFile {
    pub image: String,
    pub url: String,
    pub container_url: String,
    pub kind: String,
    pub name: String,
    pub source: String,
}

impl PickedHarnessFile {
    pub fn from_settings(settings: &BTreeMap<String, String>) -> Self {
        let get = |key: &str| settings.get(key).cloned().unwrap_or_default();
        Self {
            image: get("PICKED_HARNESS_IMAGE"),
            url: get("PICKED_HARNESS_URL"),
            container_url: get("PICKED_HARNESS_CONTAINER_URL"),
            kind: get("PICKED_HARNESS_KIND"),
            name: get("PICKED_HARNESS_NAME"),
            source: get("PICKED_HARNESS_SOURCE"),
        }
    }
}

/// Write the picked harness's file. Replaced whole, so a run reads one harness or the other.
pub fn write_picked_harness_file(
    root: &Path,
    settings: &BTreeMap<String, String>,
) -> Result<(), Problem> {
    let failed =
        |error: String| Problem::with("OpenBot couldn't record what your Bot runs on.", error);
    let path = root.join(PICKED_HARNESS_FILE);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| failed(error.to_string()))?;
    }
    let bytes = serde_json::to_vec(&PickedHarnessFile::from_settings(settings))
        .map_err(|error| failed(error.to_string()))?;
    crate::env::write_private_file(&path, &bytes).map_err(|error| failed(error.to_string()))
}

/**
The Bot engine picked, as native Self-Contained's start reads it from its own folder
([`native_picked_harness`]): which engine, and where it came from. Nothing that names a place (an
image, an address): Regular's name containers and ports native doesn't have, and native finds its
own.
*/
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NativePickedHarness {
    /// The engine's name as this release's list has it (`harness::catalogue`), e.g. "CrewAI".
    pub name: String,
    /// Always "installed": an engine this release publishes. A Bot somebody brought themselves
    /// ("byo") names an address, which this carries none of.
    pub source: String,
}

impl NativePickedHarness {
    /// `file`, when it names an engine this release installs; nothing for anything else.
    pub fn known(file: &PickedHarnessFile) -> Option<Self> {
        if file.source != "installed" {
            return None;
        }
        crate::harness::catalogue()
            .into_iter()
            .find(|row| row.image.is_some() && row.name == file.name)
            .map(|row| Self {
                name: row.name,
                source: "installed".into(),
            })
    }

    /// The settings the server is started with: the engine's name and its source, nothing more.
    pub fn settings(&self) -> BTreeMap<String, String> {
        BTreeMap::from([
            ("PICKED_HARNESS_NAME".into(), self.name.clone()),
            ("PICKED_HARNESS_SOURCE".into(), self.source.clone()),
        ])
    }
}

/// The Bot engine picked in `root` ([`PICKED_HARNESS_FILE`]), when the file is there, reads, and
/// names an engine this release installs.
pub fn native_picked_harness(root: &Path) -> Option<NativePickedHarness> {
    let bytes = std::fs::read(root.join(PICKED_HARNESS_FILE)).ok()?;
    let file: PickedHarnessFile = serde_json::from_slice(&bytes).ok()?;
    NativePickedHarness::known(&file)
}

/// The secrets the engines this changes are started with, from the credential store. No plan's
/// token: no engine holds one, the server carries a plan's model calls.
fn engine_secrets(root: &Path) -> Result<Secrets, Problem> {
    crate::vault::already_given_no_ui(root, &root.join(".env"), &crate::env::MINTED)
}

/**
Get the connection ready, for a plan: hand the server the plan's sign-in. Nothing is started,
stopped or touched: the server carries a plan's model calls itself. A ChatGPT plan's record is
already where the server reads it (the sign-in wrote it); a Claude plan's token is handed over here,
from the credential store. A connection with no plan is ready as it is.

Refused, with the step to take, when the plan was not signed in to on this computer.

Then what runs OpenBot here gets ready for the server to take the connection
([`Installation::ready_for`]).
*/
pub fn prepare(
    installation: &(impl Installation + ?Sized),
    root: &Path,
    provider: &str,
    login: &str,
) -> Result<(), Problem> {
    let intent = intent_for(provider, login)
        .ok_or_else(|| Problem::plain("OpenBot can't connect that way."))?;
    hand_over_plan(root, intent)?;
    installation.ready_for(root, provider, login)
}

/// A plan's sign-in, where the server reads it; nothing for a connection with no plan.
fn hand_over_plan(root: &Path, intent: ModelIntent) -> Result<(), Problem> {
    match Plan::of(intent) {
        None => Ok(()),
        Some(Plan::ChatGpt) => {
            if crate::env::chatgpt_sign_in_changed(root) {
                return Err(Problem::plain(crate::env::CHATGPT_SIGN_IN_CHANGED));
            }
            if !crate::env::saved_chatgpt_plan_store(root) {
                return Err(Problem::plain("Sign in to your ChatGPT plan first."));
            }
            Ok(())
        }
        Some(Plan::Claude) => {
            let token =
                crate::vault::already_given_no_ui(root, &root.join(".env"), &[CLAUDE_PLAN_TOKEN])?
                    .remove(CLAUDE_PLAN_TOKEN)
                    .filter(|token| !token.trim().is_empty())
                    .ok_or_else(|| Problem::plain("Sign in to your Claude plan first."))?;
            hand_over_claude_sign_in(root, Some(&token))
        }
    }
}

/// What the page settles on: the connection now in use, as the page names it.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub provider: String,
    pub login: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub endpoint_host: Option<String>,
}

/// What `settle` did to the engines, for the log and for tests.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Settlement {
    /// The picked Bot was restarted (or started) to speak the new connection.
    pub restarted_harness: bool,
    /// The picked Bot's own container was stopped: no Bot runs here.
    pub stopped_harness: bool,
    /// OpenBot's server was started again on the connection, its database and front kept: a
    /// server that holds a plan's sign-in in its own environment (native) learns no other way.
    pub restarted_server: bool,
}

/**
What runs OpenBot on this computer, as an in-app change of connection reaches it: Regular's
containers ([`Containers`]) or the native server. The rest of the change (the checks, the sign-in
handed over, the record for the next Start) is the same whichever runs, and stays here.
*/
pub trait Installation {
    /// Ready for the server to take the connection `provider` by `login`, before it is asked to.
    fn ready_for(&self, root: &Path, provider: &str, login: &str) -> Result<(), Problem>;
    /// Run on the connection the server now has, recorded already as `intent`.
    fn settled_on(
        &self,
        root: &Path,
        change: &Change,
        intent: ModelIntent,
    ) -> Result<Settlement, Problem>;
}

/**
The credential an in-app change runs on, from what this computer keeps: a plan's sign-in, an xAI or
Cloudflare sign-in, and for a key or an address nothing at all, because OpenBot's server keeps
those and this app never sees them. `model` is the one the page named, if any.
*/
pub fn kept_credential(
    root: &Path,
    provider: &str,
    login: &str,
    model: Option<&str>,
) -> Result<ModelCredential, Problem> {
    let intent = intent_for(provider, login)
        .ok_or_else(|| Problem::plain("OpenBot can't connect that way."))?;
    let model = model.map(str::trim).unwrap_or_default().to_string();
    Ok(match intent {
        ModelIntent::OpenAiApiKey => ModelCredential::OpenAi {
            api_key: String::new(),
        },
        ModelIntent::AnthropicApiKey => ModelCredential::Anthropic {
            api_key: String::new(),
        },
        ModelIntent::CompatibleEndpoint => ModelCredential::Compatible {
            base_url: String::new(),
            container_base_url: None,
            api_key: String::new(),
            model,
        },
        ModelIntent::ClaudePlan => ModelCredential::ClaudePlan {
            token: crate::vault::already_given_no_ui(
                root,
                &root.join(".env"),
                &[CLAUDE_PLAN_TOKEN],
            )?
            .remove(CLAUDE_PLAN_TOKEN)
            .filter(|token| !token.trim().is_empty())
            .ok_or_else(|| Problem::plain("Sign in to your Claude plan first."))?,
        },
        ModelIntent::ChatGptPlan => ModelCredential::ChatGptPlan {
            store: crate::env::read_plan_store(root)
                .ok()
                .flatten()
                .filter(|store| !store.trim().is_empty())
                .ok_or_else(|| Problem::plain("Sign in to your ChatGPT plan first."))?,
        },
        ModelIntent::XaiOauth | ModelIntent::CloudflareOauth => {
            let saved = crate::provider_oauth::read(root, provider).map_err(Problem::plain)?;
            ModelCredential::ProviderOAuth {
                provider: provider.to_string(),
                path: root
                    .join(crate::provider_oauth::FILE)
                    .to_string_lossy()
                    .into_owned(),
                proxy_token: saved.proxy_token,
                model,
            }
        }
        ModelIntent::GoogleOauth => {
            return Err(Problem::plain(crate::provider_oauth::GOOGLE_SIGN_IN_ENDED))
        }
    })
}

/// The settings `settle` compares to decide whether the picked Bot must start again.
const HARNESS_KEYS: [&str; 6] = [
    "PICKED_HARNESS_IMAGE",
    "PICKED_HARNESS_PORT",
    "PICKED_HARNESS_URL",
    "PICKED_HARNESS_CONTAINER_URL",
    "BOT_PROVIDER",
    "BOT_MODEL",
];

/**
Settle on the connection now in use, after the server took it (or, after a refusal, on the one it
reports): record it for Desktop's next Start, take back a Claude plan's sign-in it no longer uses
(`hand_over_claude_sign_in`), then have what runs OpenBot here run on it
([`Installation::settled_on`]).

Never records when the setup window last chose (`CHOSEN_AT_FILE`): this choice was made in the app,
and the server already keeps it.
*/
pub fn settle(
    installation: &(impl Installation + ?Sized),
    root: &Path,
    change: &Change,
) -> Result<Settlement, Problem> {
    let intent = record(root, change)?;
    installation.settled_on(root, change, intent)
}

/// The change, recorded for the next Start, and a Claude plan's sign-in taken back when the
/// connection is no longer that plan.
fn record(root: &Path, change: &Change) -> Result<ModelIntent, Problem> {
    let intent = intent_for(&change.provider, &change.login)
        .ok_or_else(|| Problem::plain("OpenBot can't connect that way."))?;
    Settled {
        provider: change.provider.clone(),
        login: change.login.clone(),
        model: change
            .model
            .clone()
            .filter(|model| !model.trim().is_empty()),
        endpoint_host: change
            .endpoint_host
            .clone()
            .filter(|host| !host.trim().is_empty()),
    }
    .write(root)?;
    crate::saved_intent::record_settled(root, intent)?;
    // Off a Claude plan, its token leaves the folder the server reads (`prepare` handed it over),
    // first, whatever happens to the Bot below.
    if Plan::of(intent) != Some(Plan::Claude) {
        hand_over_claude_sign_in(root, None)?;
    }
    Ok(intent)
}

/// Regular: OpenBot runs in containers on `engine`, its server reading the handed-over sign-ins.
pub struct Containers<'a> {
    pub engine: &'a Address,
}

impl Installation for Containers<'_> {
    /// Nothing: the server reads the sign-in files `prepare` handed over, on its next model call.
    fn ready_for(&self, _: &Path, _: &str, _: &str) -> Result<(), Problem> {
        Ok(())
    }

    /// When the picked Bot starts differently on the connection (the wire it speaks), restart only
    /// that container. The server, the database and every other container keep running. No
    /// connection moves the Bot to another engine: a plan is spent through the server's model
    /// gateway, whichever Bot the person picked.
    fn settled_on(
        &self,
        root: &Path,
        change: &Change,
        intent: ModelIntent,
    ) -> Result<Settlement, Problem> {
        restart_picked_bot(self.engine, root, change, intent)
    }
}

fn restart_picked_bot(
    engine: &Address,
    root: &Path,
    change: &Change,
    intent: ModelIntent,
) -> Result<Settlement, Problem> {
    // The Bot as Start picks it: the one the person chose, whatever the connection.
    let requested = crate::preparation::launch(root)
        .or_else(|| crate::preparation::installation(root))
        .and_then(|launch| launch.harness);
    // An image list that is missing or unreadable is an unfinished install, not a release without
    // the Bot: Install downloads the list again (`deployment::ReferenceError`).
    let picked = crate::harness::pick(requested.as_ref(), root).map_err(|error| match error {
        crate::harness::PickError::ImageList(detail) => crate::preparation::required(detail),
        crate::harness::PickError::Refused(detail) => Problem::with(
            "This version of OpenBot does not include the Bot that connection needs.",
            detail,
        ),
    })?;
    let ports = crate::env::Ports::read(root).map_err(|error| {
        Problem::with("OpenBot could not read its local ports.", error.to_string())
    })?;
    let mut settings = crate::env::harness_settings(picked.as_ref(), &ports);
    settings.insert("BOT_PROVIDER".into(), bot_provider(intent).into());
    let mut purge = BTreeMap::new();
    match change
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty())
    {
        Some(model)
            if matches!(
                intent,
                ModelIntent::CompatibleEndpoint
                    | ModelIntent::GoogleOauth
                    | ModelIntent::XaiOauth
                    | ModelIntent::CloudflareOauth
            ) =>
        {
            settings.insert("BOT_MODEL".into(), model.into());
        }
        _ => {
            purge.insert("BOT_MODEL".to_string(), String::new());
        }
    }
    if picked.is_none() {
        for key in [
            "PICKED_HARNESS_URL",
            "PICKED_HARNESS_IMAGE",
            "PICKED_HARNESS_KIND",
        ] {
            purge.insert(key.into(), String::new());
        }
    }
    settings.insert(
        CONNECTION_ENV.into(),
        named(&change.provider, &change.login),
    );
    settings.extend(gateway_settings());
    for retired in RETIRED_CHATGPT_PLAN_SETTINGS
        .into_iter()
        .chain(RETIRED_CLAUDE_PLAN_SETTINGS)
    {
        settings.insert(retired.into(), String::new());
    }

    let env_file = root.join(".env");
    let before = crate::env::read_already_set(&env_file, &HARNESS_KEYS)
        .map_err(|error| Problem::with("OpenBot couldn't read its settings.", error.to_string()))?;
    crate::env::write(&env_file, &settings, &purge)
        .map_err(|error| Problem::with("OpenBot couldn't save its settings.", error.to_string()))?;
    write_picked_harness_file(root, &settings)?;

    let mut settlement = Settlement::default();
    let installed = matches!(picked, Some(PickedHarness::Installed { .. }));
    if !installed {
        crate::stack::remove_alone(
            engine,
            root,
            Alone {
                profile: "harness",
                service: "agent-harness",
            },
        )?;
        settlement.stopped_harness = true;
    } else if harness_changed(&before, &settings) {
        crate::stack::recreate_harness(engine, root, &engine_secrets(root)?)?;
        settlement.restarted_harness = true;
    }
    Ok(settlement)
}

/// The wire a harness that fixes it at start speaks. Empty is Compose's default, OpenAI's.
fn bot_provider(intent: ModelIntent) -> &'static str {
    match intent {
        ModelIntent::AnthropicApiKey | ModelIntent::ClaudePlan => "anthropic",
        _ => "",
    }
}

/// Whether the picked Bot's container would start differently now.
fn harness_changed(before: &BTreeMap<String, String>, after: &BTreeMap<String, String>) -> bool {
    HARNESS_KEYS.iter().any(|key| {
        let value = |settings: &BTreeMap<String, String>| {
            let value = settings.get(*key).map(|value| value.trim()).unwrap_or("");
            match (*key, value) {
                ("BOT_PROVIDER", "") => "openai".to_string(),
                _ => value.to_string(),
            }
        };
        value(before) != value(after)
    })
}

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConnection {
    /// The connection Start last saved; None before one was chosen.
    pub kind: Option<ModelIntent>,
    /// The model named on the setup screen. Only an address or a provider sign-in names one; with a
    /// key or a plan the server picks the provider's own.
    pub model: Option<String>,
    /// The host of a custom address, so the page can distinguish a named endpoint preset from a
    /// person's own server. Only the host: an address can carry a password or a key.
    pub endpoint_host: Option<String>,
}

/// What `root` starts with. Missing or unreadable records read as nothing chosen.
pub fn read(root: &Path) -> AiConnection {
    let kind = SavedIntent::read(root).model;
    let values = crate::vault::already_given_file_only(
        &root.join(".env"),
        &["BOT_MODEL", "OPENAI_BASE_URL"],
    );
    let named = |key: &str| {
        values
            .get(key)
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    let model = matches!(
        kind,
        Some(
            ModelIntent::CompatibleEndpoint
                | ModelIntent::GoogleOauth
                | ModelIntent::XaiOauth
                | ModelIntent::CloudflareOauth
        )
    )
    .then(|| named("BOT_MODEL"))
    .flatten();
    let endpoint_host = (kind == Some(ModelIntent::CompatibleEndpoint))
        .then(|| named("OPENAI_BASE_URL"))
        .flatten()
        .and_then(|address| {
            tauri::Url::parse(&address)
                .ok()?
                .host_str()
                .map(str::to_owned)
        });
    AiConnection {
        kind,
        model,
        endpoint_host,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::HarnessChoice;

    fn root(name: &str, intent: &str, env: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "openbot-ai-connection-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        if !intent.is_empty() {
            std::fs::write(root.join(crate::saved_intent::FILE), intent).unwrap();
        }
        std::fs::write(root.join(".env"), env).unwrap();
        root
    }

    #[test]
    fn a_claude_plan_says_so_and_never_its_token() {
        let root = root(
            "claude-plan",
            r#"{"version":1,"categories":["claude-plan"],"model":"claude-plan"}"#,
            "CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-secret\n",
        );
        let connection = read(&root);
        assert_eq!(connection.kind, Some(ModelIntent::ClaudePlan));
        assert_eq!(connection.model, None);
        let said = serde_json::to_string(&connection).unwrap();
        assert_eq!(
            said,
            r#"{"kind":"claude-plan","model":null,"endpointHost":null}"#
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_openai_api_key_says_so_and_never_the_key() {
        let root = root(
            "openai-key",
            r#"{"version":1,"categories":["open-ai-api-key"],"model":"open-ai-api-key"}"#,
            // A model left by hand is not what a key starts with: the server picks OpenAI's own.
            "OPENAI_API_KEY=sk-proj-secret\nBOT_MODEL=stale\n",
        );
        let said = serde_json::to_string(&read(&root)).unwrap();
        assert_eq!(
            said,
            r#"{"kind":"open-ai-api-key","model":null,"endpointHost":null}"#
        );
        assert!(!said.contains("secret"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_custom_address_gives_its_host_and_model_only() {
        let root = root(
            "compatible",
            r#"{"version":1,"categories":["compatible-endpoint-api-key"],"model":"compatible-endpoint","compatible_endpoint":"https://me:pw@api.x.ai/v1?key=k"}"#,
            "OPENAI_BASE_URL=https://me:pw@api.x.ai/v1?key=k\nBOT_MODEL=grok-4.7\nOPENAI_API_KEY=xai-secret\n",
        );
        let said = serde_json::to_string(&read(&root)).unwrap();
        assert_eq!(
            said,
            r#"{"kind":"compatible-endpoint","model":"grok-4.7","endpointHost":"api.x.ai"}"#
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Changing the connection reads the picked Bot's image from the release's list. A list that
    /// is gone is an unfinished install, not a release without the Bot; a list without the Bot
    /// still says that.
    #[test]
    fn a_change_with_the_image_list_gone_is_an_install_problem_not_a_missing_bot() {
        let root = root("image-list-gone", "", "");
        std::fs::write(root.join("docker-compose.yml"), "services:\n  server: {}\n").unwrap();
        let list = serde_json::json!({
            "version": "v0.0.8",
            "images": { "server": { "reference": "ghcr.io/copilotkit/openbot-server@sha256:00" } },
        })
        .to_string();
        std::fs::write(crate::deployment::images_path(&root), &list).unwrap();
        crate::deployment::record(&root, "v0.0.8", false).unwrap();
        let bot = crate::harness::HarnessChoice {
            id: crate::harness::DEFAULT_HARNESS.into(),
            agent_url: None,
        };
        crate::preparation::record(&root, Some(&bot), vec!["synthetic-image".into()]).unwrap();
        let engine = Address::new(crate::engine::Engine::Docker, None);
        let change = Change {
            provider: "openai".into(),
            login: "api-key".into(),
            model: None,
            endpoint_host: None,
        };

        // The list is there and names no such Bot: the release's answer.
        let refused = settle(&Containers { engine: &engine }, &root, &change).unwrap_err();
        assert_eq!(
            refused.said,
            "This version of OpenBot does not include the Bot that connection needs."
        );

        std::fs::remove_file(crate::deployment::images_path(&root)).unwrap();
        let refused = settle(&Containers { engine: &engine }, &root, &change).unwrap_err();
        assert!(!refused.said.contains("does not include"), "{refused:?}");
        assert_eq!(refused.said, crate::preparation::REQUIRED, "{refused:?}");
        assert_eq!(
            refused.connection,
            Some(crate::problem::Connection::Installation)
        );
        assert!(
            refused
                .detail
                .as_deref()
                .is_some_and(|detail| detail.contains("container-images.json")),
            "{refused:?}"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn nothing_chosen_reads_as_nothing() {
        let root = root("none", "", "");
        assert_eq!(read(&root), AiConnection::default());
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Every pair the setup window offers names one connection, and nothing else does.
    #[test]
    fn each_way_in_the_setup_window_offers_is_one_connection() {
        for (provider, login, intent) in [
            ("openai", "api-key", ModelIntent::OpenAiApiKey),
            ("anthropic", "api-key", ModelIntent::AnthropicApiKey),
            ("anthropic", "plan", ModelIntent::ClaudePlan),
            ("openai", "plan", ModelIntent::ChatGptPlan),
            ("google", "oauth", ModelIntent::GoogleOauth),
            ("xai", "oauth", ModelIntent::XaiOauth),
            ("cloudflare", "oauth", ModelIntent::CloudflareOauth),
            ("google", "endpoint", ModelIntent::CompatibleEndpoint),
            ("xai", "endpoint", ModelIntent::CompatibleEndpoint),
            ("trustedrouter", "endpoint", ModelIntent::CompatibleEndpoint),
            ("privatemode", "endpoint", ModelIntent::CompatibleEndpoint),
            (
                "openai-compatible",
                "endpoint",
                ModelIntent::CompatibleEndpoint,
            ),
        ] {
            assert_eq!(
                intent_for(provider, login),
                Some(intent),
                "{provider} {login}"
            );
        }
        for (provider, login) in [
            ("openai", "endpoint"),
            ("google", "plan"),
            ("trustedrouter", "oauth"),
            ("privatemode", "oauth"),
            ("anthropic", "oauth"),
            ("", ""),
        ] {
            assert_eq!(intent_for(provider, login), None, "{provider} {login}");
        }
    }

    /// A connection recorded for a provider OpenBot no longer offers (any id this version doesn't
    /// name) is still read without a panic, but names no connection here: nothing resumes it as a
    /// kept one, and settling on it or preparing it is refused in words before anything is written.
    /// The setup window then sets up another AI, as for any choice it can't resume.
    #[test]
    fn a_recorded_connection_for_a_provider_no_longer_offered_resumes_nothing() {
        let root = root("retired-provider", "", "");
        for login in ["endpoint", "oauth", "api-key", "plan"] {
            assert_eq!(intent_for("retired-ai", login), None, "retired-ai {login}");
        }
        Settled {
            provider: "retired-ai".into(),
            login: "endpoint".into(),
            model: Some("retired-model".into()),
            endpoint_host: Some("api.retired-ai.example".into()),
        }
        .write(&root)
        .unwrap();
        let kept = Settled::read(&root).expect("a recorded connection is still read");
        for (provider, login) in [
            ("openai-compatible", "endpoint"),
            ("retired-ai", "endpoint"),
            ("openai", "api-key"),
            ("anthropic", "plan"),
        ] {
            assert!(!kept.names(provider, login), "{provider} {login}");
        }
        assert_eq!(
            connection_setting(&ModelCredential::Compatible {
                base_url: "https://api.retired-ai.example/v1".into(),
                container_base_url: None,
                api_key: "sentinel-key".into(),
                model: "retired-model".into(),
            })
            .as_deref(),
            Some(r#"{"login":"endpoint","provider":"openai-compatible"}"#)
        );

        let engine = Address::new(crate::engine::Engine::Docker, None);
        let change = Change {
            provider: "retired-ai".into(),
            login: "endpoint".into(),
            model: Some("retired-model".into()),
            endpoint_host: Some("api.retired-ai.example".into()),
        };
        let refused = settle(&Containers { engine: &engine }, &root, &change).unwrap_err();
        assert_eq!(refused.said, "OpenBot can't connect that way.");
        let refused = prepare(
            &Containers { engine: &engine },
            &root,
            "retired-ai",
            "endpoint",
        )
        .unwrap_err();
        assert_eq!(refused.said, "OpenBot can't connect that way.");
        // Nothing was written over what was recorded.
        assert_eq!(Settled::read(&root), Some(kept));
        assert!(!root.join(crate::saved_intent::FILE).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The server is told which connection, by provider and way in, and never a key or an address.
    #[test]
    fn the_server_is_told_the_connection_and_never_its_key() {
        for (credential, said) in [
            (
                ModelCredential::OpenAi {
                    api_key: "sentinel-key".into(),
                },
                r#"{"login":"api-key","provider":"openai"}"#,
            ),
            (
                ModelCredential::ClaudePlan {
                    token: "sentinel-key".into(),
                },
                r#"{"login":"plan","provider":"anthropic"}"#,
            ),
            (
                ModelCredential::Compatible {
                    base_url: "https://generativelanguage.googleapis.com/v1beta/openai/".into(),
                    container_base_url: None,
                    api_key: "sentinel-key".into(),
                    model: "gemini-3.1-pro-preview".into(),
                },
                r#"{"login":"endpoint","provider":"google"}"#,
            ),
            (
                ModelCredential::Compatible {
                    base_url: "https://api.trustedrouter.com/v1".into(),
                    container_base_url: None,
                    api_key: "sentinel-key".into(),
                    model: "anthropic/claude-sonnet-5.5".into(),
                },
                r#"{"login":"endpoint","provider":"trustedrouter"}"#,
            ),
            (
                ModelCredential::Compatible {
                    base_url: "https://proxyless-api.privatemode.ai/v1".into(),
                    container_base_url: None,
                    api_key: "sentinel-key".into(),
                    model: "glm-latest".into(),
                },
                r#"{"login":"endpoint","provider":"privatemode"}"#,
            ),
            (
                ModelCredential::Compatible {
                    base_url: "http://127.0.0.1:11434/v1".into(),
                    container_base_url: None,
                    api_key: String::new(),
                    model: "llama".into(),
                },
                r#"{"login":"endpoint","provider":"openai-compatible"}"#,
            ),
            (
                ModelCredential::ProviderOAuth {
                    provider: "xai".into(),
                    path: "/x".into(),
                    proxy_token: "sentinel-key".into(),
                    model: "grok".into(),
                },
                r#"{"login":"oauth","provider":"xai"}"#,
            ),
        ] {
            let setting = connection_setting(&credential).unwrap();
            assert_eq!(setting, said);
            assert!(!setting.contains("sentinel"));
        }
        assert_eq!(connection_setting(&ModelCredential::None), None);
    }

    /**
    A Claude plan runs nothing of its own: its sign-in is handed to the server in the sign-in
    folder, readable by the person alone, when somebody signs in in the app (`prepare`) and at every
    Start on the plan, and taken back (`{}`) off it. Never before a sign-in: then `prepare` says to
    sign in first and hands nothing over.
    */
    #[test]
    fn a_claude_plan_kept_only_in_an_older_settings_file_survives_the_start_that_empties_it() {
        // An install from before the vault: the token only in `.env`, as Start once wrote it.
        let root = root(
            "claude-legacy-token",
            r#"{"version":1,"categories":["claude-plan"],"model":"claude-plan"}"#,
            "CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-synthetic-legacy\n",
        );
        assert!(!crate::vault::stored(&root, CLAUDE_PLAN_TOKEN));
        let found =
            crate::vault::already_given_no_ui(&root, &root.join(".env"), &[CLAUDE_PLAN_TOKEN])
                .unwrap();
        let token = found.get(CLAUDE_PLAN_TOKEN).cloned().unwrap();

        // Start runs on it: handed over, and kept in the vault before `.env` is emptied.
        hand_over_claude_sign_in_at_start(&root, &ModelCredential::ClaudePlan { token }).unwrap();
        std::fs::write(root.join(".env"), "CLAUDE_CODE_OAUTH_TOKEN=\n").unwrap();

        // The next Start still finds it.
        let again =
            crate::vault::already_given_no_ui(&root, &root.join(".env"), &[CLAUDE_PLAN_TOKEN])
                .unwrap();
        assert_eq!(
            again.get(CLAUDE_PLAN_TOKEN).map(String::as_str),
            Some("sk-ant-oat01-synthetic-legacy")
        );
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_claude_plan_is_handed_to_the_server_and_taken_back_off_the_plan() {
        let root = root(
            "claude-hand-over",
            r#"{"version":1,"categories":["claude-plan"],"model":"claude-plan"}"#,
            "",
        );
        let engine = Address::new(crate::engine::Engine::Docker, None);
        let file = root.join(CLAUDE_SIGN_IN_FILE);
        let record = || -> serde_json::Value {
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap()
        };

        // Not signed in yet: said so, and nothing handed over.
        let refused =
            prepare(&Containers { engine: &engine }, &root, "anthropic", "plan").unwrap_err();
        assert_eq!(refused.said, "Sign in to your Claude plan first.");
        assert!(!file.exists());

        // Signed in in the app: the token is handed over as the server reads it.
        crate::vault::remember(&root, CLAUDE_PLAN_TOKEN, "sk-ant-oat01-synthetic-first").unwrap();
        prepare(&Containers { engine: &engine }, &root, "anthropic", "plan").unwrap();
        assert_eq!(
            record(),
            serde_json::json!({ "version": 1, "accessToken": "sk-ant-oat01-synthetic-first" })
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            // A regular file the person alone can read and write.
            assert_eq!(
                std::fs::metadata(&file).unwrap().permissions(),
                std::fs::Permissions::from_mode(0o100600)
            );
        }

        // Signed in again while on the plan: handed over at once, no restart.
        signed_in_to_claude(&root, "sk-ant-oat01-synthetic-second").unwrap();
        assert_eq!(record()["accessToken"], "sk-ant-oat01-synthetic-second");

        // The next Start on the plan: its token.
        let on_the_plan = ModelCredential::ClaudePlan {
            token: "sk-ant-oat01-synthetic-third".into(),
        };
        hand_over_claude_sign_in_at_start(&root, &on_the_plan).unwrap();
        assert_eq!(record()["accessToken"], "sk-ant-oat01-synthetic-third");

        // Off the plan: taken back, at a change in the app and at a Start on another connection.
        // Settling goes on to the Bot's container, through an engine connection that isn't there,
        // so it fails there on every machine, with or without a container engine running (on Linux
        // CI Docker runs, and removing a Bot that isn't there would succeed). The sign-in is taken
        // back before that, whatever happens to the Bot.
        let nowhere = Address::new(
            crate::engine::Engine::Podman,
            Some("openbot-test-no-such-connection".into()),
        );
        let to_a_key = Change {
            provider: "anthropic".into(),
            login: "api-key".into(),
            model: None,
            endpoint_host: None,
        };
        assert!(settle(&Containers { engine: &nowhere }, &root, &to_a_key).is_err());
        assert_eq!(record(), serde_json::json!({}));
        hand_over_claude_sign_in_at_start(&root, &on_the_plan).unwrap();
        let on_a_key = ModelCredential::Anthropic {
            api_key: "sk-ant-api-synthetic".into(),
        };
        hand_over_claude_sign_in_at_start(&root, &on_a_key).unwrap();
        assert_eq!(record(), serde_json::json!({}));

        // A key's change hands nothing of Claude's over, and nor does a sign-in to the plan made
        // while the connection is something else: `prepare` does, when the plan is connected.
        prepare(&Containers { engine: &engine }, &root, "openai", "api-key").unwrap();
        signed_in_to_claude(&root, "sk-ant-oat01-synthetic-fourth").unwrap();
        assert_eq!(record(), serde_json::json!({}));
        crate::vault::forget(&root, CLAUDE_PLAN_TOKEN).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Every Start writes the gateway's addresses and where each plan's sign-in is, so a connection
    /// changed in the app reaches the server with no restart. What an earlier release wrote for a
    /// plan's own engine is written empty.
    #[test]
    fn every_start_names_the_gateway_and_where_each_plan_is_reached() {
        let settings = gateway_settings();
        assert_eq!(
            settings["OPENBOT_MODEL_GATEWAY_URL"],
            "http://server:3001/api/model-provider"
        );
        assert_eq!(
            settings["MODEL_GATEWAY_OPENAI_URL"],
            "http://server:3001/api/model-provider/v1"
        );
        assert_eq!(
            settings["MODEL_GATEWAY_ANTHROPIC_URL"],
            "http://server:3001/api/model-provider/anthropic"
        );
        assert!(!settings.contains_key("CLAUDE_PLAN_HARNESS_URL"));
        assert!(!settings.contains_key("CHATGPT_PLAN_HARNESS_URL"));
        let root = crate::test_support::temp_root("ai-start-settings");
        std::fs::create_dir_all(&root).unwrap();
        let started = start_settings(&root);
        assert_eq!(
            started[CHATGPT_SIGN_IN_FILE_ENV],
            ".langchain/chatgpt-auth.json"
        );
        assert_eq!(
            started[CHATGPT_SIGN_IN_FILE_ENV],
            crate::env::CHATGPT_STORE_FILE
        );
        assert_eq!(
            std::path::Path::new(&started[CLAUDE_SIGN_IN_FILE_ENV]),
            root.join(".openbot/claude-plan-sign-in.json")
        );
        for retired in RETIRED_CHATGPT_PLAN_SETTINGS
            .into_iter()
            .chain(RETIRED_CLAUDE_PLAN_SETTINGS)
        {
            assert_eq!(started[retired], "", "{retired}");
        }
        std::fs::remove_dir_all(root).unwrap();
        assert!(crate::env::MINTED.contains(&GATEWAY_TOKEN));
        assert!(crate::vault::is_secret(GATEWAY_TOKEN));
    }

    /// A choice made in the setup window is recorded with its time and ends the one changed in the
    /// app; one changed in the app names only its own connection.
    #[test]
    fn a_setup_choice_is_timed_and_replaces_the_one_changed_in_the_app() {
        let root = crate::test_support::temp_root("ai-chosen-at");
        std::fs::create_dir_all(&root).unwrap();
        assert_eq!(chosen_at(&root), None);
        Settled {
            provider: "google".into(),
            login: "endpoint".into(),
            model: Some("gemini-3.1-pro-preview".into()),
            endpoint_host: Some("generativelanguage.googleapis.com".into()),
        }
        .write(&root)
        .unwrap();
        let kept = Settled::read(&root).unwrap();
        // The setup window resumes every address as the compatible endpoint row.
        assert!(kept.names("openai-compatible", "endpoint"));
        assert!(!kept.names("openai", "api-key"));
        record_chosen_at(&root).unwrap();
        let at = chosen_at(&root).expect("recorded");
        assert!(
            time::OffsetDateTime::parse(&at, &time::format_description::well_known::Rfc3339)
                .is_ok()
        );
        assert_eq!(Settled::read(&root), None);
        assert_eq!(start_settings(&root)[CHOSEN_AT_ENV], at);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// The picked Bot starts again only when what it starts with changed.
    #[test]
    fn the_picked_bot_starts_again_only_when_its_settings_changed() {
        let settings = |pairs: &[(&str, &str)]| -> BTreeMap<String, String> {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect()
        };
        let before = settings(&[
            ("PICKED_HARNESS_IMAGE", "image"),
            ("PICKED_HARNESS_CONTAINER_URL", "http://agent-harness:4215"),
            ("BOT_PROVIDER", ""),
        ]);
        assert!(!harness_changed(
            &before,
            &settings(&[
                ("PICKED_HARNESS_IMAGE", "image"),
                ("PICKED_HARNESS_CONTAINER_URL", "http://agent-harness:4215"),
                ("BOT_PROVIDER", "openai"),
            ])
        ));
        assert!(harness_changed(
            &before,
            &settings(&[
                ("PICKED_HARNESS_IMAGE", "image"),
                ("PICKED_HARNESS_CONTAINER_URL", "http://agent-harness:4215"),
                ("BOT_PROVIDER", "anthropic"),
            ])
        ));
    }

    /*
     * ON A REAL ENGINE, with this repository's own docker-compose.yml: the connection changed in the
     * app starts and stops one container at a time, and everything else keeps running.
     *
     * Needs Docker, so ignored unless asked for, as the other live tests are; CI runs them on Linux:
     *
     *   cargo test --lib ai_connection::tests::real_engine -- --ignored --test-threads=1
     *
     * The Claude Agent SDK harness image is built from this tree, unless
     * OPENBOT_TEST_CLAUDE_SDK_IMAGE names one already built.
     */
    fn claude_sdk_image() -> String {
        if let Ok(image) = std::env::var("OPENBOT_TEST_CLAUDE_SDK_IMAGE") {
            return image;
        }
        let image = "openbot-test-agent-claude-sdk:live".to_string();
        let tree = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let built = std::process::Command::new("docker")
            .args(["build", "--quiet", "-f"])
            .arg(tree.join("agent-claude-sdk/Dockerfile"))
            .args(["-t", &image])
            .arg(&tree)
            .output()
            .unwrap();
        assert!(
            built.status.success(),
            "{}",
            String::from_utf8_lossy(&built.stderr)
        );
        image
    }
    struct RealStack {
        root: std::path::PathBuf,
        engine: Address,
        project: String,
    }

    impl RealStack {
        fn new(label: &str) -> Self {
            let image = claude_sdk_image();
            let root = crate::test_support::temp_root(label);
            std::fs::create_dir_all(root.join(".openbot")).unwrap();
            std::fs::create_dir_all(root.join(".langchain")).unwrap();
            std::fs::copy(
                Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docker-compose.yml"),
                root.join("docker-compose.yml"),
            )
            .unwrap();
            let project = format!("openbot-s4-{}-{}", label, std::process::id());
            std::fs::write(
                root.join(crate::stack::PROJECT_FILE),
                serde_json::json!({ "project": project }).to_string(),
            )
            .unwrap();
            std::fs::write(root.join(".openbot-deployment"), "{}").unwrap();
            std::fs::write(
                crate::deployment::images_path(&root),
                serde_json::json!({
                    "version": "test",
                    "images": { "agent-claude-sdk": { "reference": image } }
                })
                .to_string(),
            )
            .unwrap();
            let free = || {
                std::net::TcpListener::bind("127.0.0.1:0")
                    .unwrap()
                    .local_addr()
                    .unwrap()
                    .port()
            };
            // The Bot the person picked: the Claude Agent SDK, on the gateway token.
            crate::preparation::record(
                &root,
                Some(&HarnessChoice {
                    id: "claude-agent-sdk".into(),
                    agent_url: None,
                }),
                vec![],
            )
            .unwrap();
            // As Start writes them for that Bot on an Anthropic key.
            let ports = crate::env::Ports {
                harness: Some(free()),
                ..Default::default()
            };
            let picked = crate::harness::picked(
                Some(&HarnessChoice {
                    id: "claude-agent-sdk".into(),
                    agent_url: None,
                }),
                &root,
            )
            .unwrap();
            let mut env = crate::env::harness_settings(picked.as_ref(), &ports);
            env.extend(ports.settings());
            env.insert("POSTGRES_PORT".into(), free().to_string());
            env.insert("BOT_PROVIDER".into(), "anthropic".into());
            env.extend(gateway_settings());
            crate::env::write(&root.join(".env"), &env, &BTreeMap::new()).unwrap();
            for (key, value) in [
                (GATEWAY_TOKEN, "real-engine-gateway-token"),
                ("MANAGED_AGENT_TOKEN", "real-engine-managed-token"),
                (CLAUDE_PLAN_TOKEN, "real-engine-plan-token"),
            ] {
                crate::vault::remember(&root, key, value).unwrap();
            }
            let stack = Self {
                root,
                engine: Address::new(crate::engine::Engine::Docker, None),
                project,
            };
            // The rest of OpenBot, as Start raised it: the database and the picked Bot.
            let secrets = engine_secrets(&stack.root).unwrap();
            let output = crate::stack::compose_command_for(&stack.engine, &stack.root, &secrets)
                .args(["up", "-d", "--wait", "postgres"])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            // On its host port, through the overlay Start's own `up` uses.
            crate::stack::recreate_harness(&stack.engine, &stack.root, &secrets).unwrap();
            stack
        }

        /// Each running container of the project, by service: its id and when it started.
        fn running(&self) -> BTreeMap<String, String> {
            let listed = self
                .engine
                .command()
                .args(["ps", "--filter"])
                .arg(format!("label=com.docker.compose.project={}", self.project))
                .args(["--format", "{{.ID}}"])
                .output()
                .unwrap();
            String::from_utf8_lossy(&listed.stdout)
                .split_whitespace()
                .map(|id| {
                    let inspected = self
                        .engine
                        .command()
                        .args([
                            "inspect",
                            "--format",
                            "{{index .Config.Labels \"com.docker.compose.service\"}} {{.Id}} {{.State.StartedAt}} {{json .State}}",
                            id,
                        ])
                        .output()
                        .unwrap();
                    let said = String::from_utf8_lossy(&inspected.stdout).trim().to_string();
                    let (service, rest) = said.split_once(' ').unwrap_or_else(|| {
                        panic!(
                            "inspect {id}: {said:?} {}",
                            String::from_utf8_lossy(&inspected.stderr)
                        )
                    });
                    // Its id, when it started, and its health where it has a check.
                    let (started, state) = rest.split_once(" {").unwrap();
                    let state: serde_json::Value =
                        serde_json::from_str(&format!("{{{state}")).unwrap();
                    let health = state["Health"]["Status"].as_str().unwrap_or("");
                    (service.to_string(), format!("{started} {health}").trim().to_string())
                })
                .collect()
        }
    }

    impl Drop for RealStack {
        fn drop(&mut self) {
            let _ = crate::stack::compose_command_for(&self.engine, &self.root, &Secrets::new())
                .args(["--profile", "harness", "down", "--volumes"])
                .output();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /**
    Changing the AI connection in the app leaves OpenBot running.

    Signing in to a Claude plan starts nothing: the plan's sign-in is handed to the server, and the
    database and the picked Bot keep their containers. Moving to an Anthropic key takes the sign-in
    back and leaves the Bot, which already speaks Anthropic's wire through the gateway, as it was;
    moving to an OpenAI key restarts the Bot alone, to speak OpenAI's wire, and the database never
    stops. No release's Claude plan model service is ever started.
    */
    #[test]
    #[ignore = "needs Docker"]
    fn real_engine_changing_the_connection_in_the_app_leaves_openbot_running() {
        let stack = RealStack::new("change");
        let at_start = stack.running();
        assert_eq!(
            at_start.keys().collect::<Vec<_>>(),
            vec!["agent-harness", "postgres"],
            "{at_start:?}"
        );

        prepare(
            &Containers {
                engine: &stack.engine,
            },
            &stack.root,
            "anthropic",
            "plan",
        )
        .unwrap();
        assert_eq!(
            stack.running(),
            at_start,
            "a plan started or touched something"
        );
        let handed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(stack.root.join(CLAUDE_SIGN_IN_FILE)).unwrap())
                .unwrap();
        assert_eq!(handed["accessToken"], "real-engine-plan-token");

        let to_key = Change {
            provider: "anthropic".into(),
            login: "api-key".into(),
            model: None,
            endpoint_host: None,
        };
        let settled = settle(
            &Containers {
                engine: &stack.engine,
            },
            &stack.root,
            &to_key,
        )
        .unwrap();
        assert!(
            !settled.restarted_harness && !settled.stopped_harness,
            "{settled:?}"
        );
        assert_eq!(stack.running(), at_start);
        let handed: serde_json::Value =
            serde_json::from_slice(&std::fs::read(stack.root.join(CLAUDE_SIGN_IN_FILE)).unwrap())
                .unwrap();
        assert_eq!(handed, serde_json::json!({}));

        let to_openai = Change {
            provider: "openai".into(),
            login: "api-key".into(),
            model: None,
            endpoint_host: None,
        };
        let settled = settle(
            &Containers {
                engine: &stack.engine,
            },
            &stack.root,
            &to_openai,
        )
        .unwrap();
        assert!(settled.restarted_harness, "{settled:?}");
        let on_openai = stack.running();
        assert_eq!(
            on_openai["postgres"], at_start["postgres"],
            "the database stopped"
        );
        assert_ne!(on_openai["agent-harness"], at_start["agent-harness"]);
        assert_eq!(on_openai.len(), 2, "{on_openai:?}");
        // Recorded for the next Start, and the server reads the Bot from its file.
        assert_eq!(
            SavedIntent::read(&stack.root).model,
            Some(ModelIntent::OpenAiApiKey)
        );
        let picked: PickedHarnessFile =
            serde_json::from_slice(&std::fs::read(stack.root.join(PICKED_HARNESS_FILE)).unwrap())
                .unwrap();
        assert_eq!(picked.container_url, "http://agent-harness:4212");
    }

    /// A Claude plan never signed in to starts nothing and says what to do, on a real engine; a key
    /// needs nothing of its own either.
    #[test]
    #[ignore = "needs Docker"]
    fn real_engine_a_plan_starts_nothing_and_says_to_sign_in_first() {
        let stack = RealStack::new("alone");
        let before = stack.running();
        crate::vault::forget(&stack.root, CLAUDE_PLAN_TOKEN).unwrap();
        let refused = prepare(
            &Containers {
                engine: &stack.engine,
            },
            &stack.root,
            "anthropic",
            "plan",
        )
        .unwrap_err();
        assert_eq!(refused.said, "Sign in to your Claude plan first.");
        assert_eq!(stack.running(), before);
        prepare(
            &Containers {
                engine: &stack.engine,
            },
            &stack.root,
            "openai",
            "api-key",
        )
        .unwrap();
        assert_eq!(stack.running(), before);
    }
}
