//! Root-local hints about credentials explicitly saved by Start. No protected-store discovery.
//! A hint records past persistence, never current authentication or the outcome of starting services.
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use crate::env::ModelCredential;
use crate::problem::Problem;

pub const FILE: &str = ".openbot-saved.json";

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "kebab-case")]
pub enum Category {
    Intelligence,
    OpenAiApiKey,
    AnthropicApiKey,
    ClaudePlan,
    ChatGptPlan,
    CompatibleEndpointApiKey,
    GoogleOauth,
    XaiOauth,
    CloudflareOauth,
}

// A closed enum intentionally cannot contain fields from the secret-bearing ChosenModel request.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModelIntent {
    OpenAiApiKey,
    AnthropicApiKey,
    ClaudePlan,
    ChatGptPlan,
    CompatibleEndpoint,
    GoogleOauth,
    XaiOauth,
    CloudflareOauth,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavedIntent {
    version: u8,
    pub categories: BTreeSet<Category>,
    pub model: Option<ModelIntent>,
    #[serde(default)]
    pub compatible_endpoint: Option<String>,
}

impl Default for SavedIntent {
    fn default() -> Self {
        Self {
            version: 1,
            categories: BTreeSet::new(),
            model: None,
            compatible_endpoint: None,
        }
    }
}

impl SavedIntent {
    pub fn has_compatible_key_for(&self, base_url: &str) -> bool {
        self.model == Some(ModelIntent::CompatibleEndpoint)
            && self
                .categories
                .contains(&Category::CompatibleEndpointApiKey)
            && self.compatible_endpoint.as_deref() == Some(base_url.trim())
    }

    /// Missing, unreadable and invalid records are unknown. Never discover or migrate secrets here.
    pub fn read(root: &Path) -> Self {
        std::fs::read(root.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(|record| record.version == 1)
            .unwrap_or_default()
    }

    fn record(&mut self, secrets: &BTreeMap<String, String>, credential: &ModelCredential) {
        for (key, category) in [
            ("INTELLIGENCE_API_KEY", Category::Intelligence),
            ("OPENAI_API_KEY", Category::OpenAiApiKey),
            ("ANTHROPIC_API_KEY", Category::AnthropicApiKey),
            ("CLAUDE_CODE_OAUTH_TOKEN", Category::ClaudePlan),
        ] {
            if let Some(value) = secrets.get(key) {
                if value.trim().is_empty() {
                    self.categories.remove(&category);
                } else {
                    self.categories.insert(category);
                }
            }
        }
        // Compatible endpoints share the legacy OPENAI_API_KEY slot, but that key was not
        // established for the OpenAI provider. Keep its recorded hint out of that provider's UI.
        self.categories.remove(&Category::CompatibleEndpointApiKey);
        self.compatible_endpoint = None;
        if let ModelCredential::Compatible {
            base_url, api_key, ..
        } = credential
        {
            self.categories.remove(&Category::OpenAiApiKey);
            if has_endpoint_key(api_key) {
                self.categories.insert(Category::CompatibleEndpointApiKey);
                self.compatible_endpoint = Some(base_url.trim().to_string());
            }
        }
        // write_plan_store persists the selected plan, and clears it for other selections.
        self.categories.remove(&Category::ChatGptPlan);
        self.categories.remove(&Category::GoogleOauth);
        self.categories.remove(&Category::XaiOauth);
        self.categories.remove(&Category::CloudflareOauth);
        if matches!(credential, ModelCredential::ProviderOAuth { .. }) {
            self.categories.remove(&Category::OpenAiApiKey);
        }
        if matches!(credential, ModelCredential::None) {
            self.model = None;
            return;
        }
        self.model = Some(match credential {
            ModelCredential::None => unreachable!("no model selection was handled above"),
            ModelCredential::OpenAi { .. } => ModelIntent::OpenAiApiKey,
            ModelCredential::Anthropic { .. } => ModelIntent::AnthropicApiKey,
            ModelCredential::ClaudePlan { .. } => ModelIntent::ClaudePlan,
            ModelCredential::ChatGptPlan { store } => {
                if !store.trim().is_empty() {
                    self.categories.insert(Category::ChatGptPlan);
                }
                ModelIntent::ChatGptPlan
            }
            ModelCredential::Compatible { .. } => ModelIntent::CompatibleEndpoint,
            ModelCredential::ProviderOAuth { provider, .. } => {
                if provider == "google" {
                    self.categories.insert(Category::GoogleOauth);
                    ModelIntent::GoogleOauth
                } else if provider == "cloudflare" {
                    self.categories.insert(Category::CloudflareOauth);
                    ModelIntent::CloudflareOauth
                } else {
                    self.categories.insert(Category::XaiOauth);
                    ModelIntent::XaiOauth
                }
            }
        });
    }

    fn write(&self, root: &Path) -> std::io::Result<()> {
        crate::env::write_private_file(&root.join(FILE), &serde_json::to_vec(self)?)
    }
}

/**
Record a connection the person changed inside OpenBot, for Desktop's next Start: the connection it
starts with, and the plan or sign-in kept on this computer for it. The keys of every other
connection stay where they are, as the saved keys they still are.

A key typed in the app is kept by OpenBot itself, never here, so an API key or address chosen there
records no key category: Start then carries on with the connection OpenBot keeps
(`crate::ai_connection::Settled`).
*/
pub fn record_settled(root: &Path, intent: ModelIntent) -> Result<(), Problem> {
    let mut record = SavedIntent::read(root);
    record.model = Some(intent);
    match intent {
        ModelIntent::ClaudePlan if crate::vault::stored(root, "CLAUDE_CODE_OAUTH_TOKEN") => {
            record.categories.insert(Category::ClaudePlan);
        }
        ModelIntent::ChatGptPlan if crate::env::saved_chatgpt_plan_store(root) => {
            record.categories.insert(Category::ChatGptPlan);
        }
        ModelIntent::GoogleOauth => {
            record.categories.insert(Category::GoogleOauth);
        }
        ModelIntent::XaiOauth => {
            record.categories.insert(Category::XaiOauth);
        }
        ModelIntent::CloudflareOauth => {
            record.categories.insert(Category::CloudflareOauth);
        }
        _ => {}
    }
    record.write(root).map_err(|error| {
        Problem::with(
            "OpenBot couldn't record the new AI connection for its next start.",
            error.to_string(),
        )
    })
}

// The runtime OPENAI_API_KEY slot is shared with first-party OpenAI. Keep the endpoint binding
// and its key together, so a later partially persisted provider change cannot relabel that key.
pub const COMPATIBLE_CREDENTIAL: &str = "OPENAI_COMPATIBLE_CREDENTIAL";

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CompatibleCredential {
    base_url: String,
    api_key: String,
}

/// Whether `api_key` is a key at all: neither blank nor the keyless placeholder Regular's Start
/// writes for an endpoint that needs none (`env::NO_KEY_NEEDED`).
pub(crate) fn has_endpoint_key(api_key: &str) -> bool {
    !api_key.trim().is_empty() && api_key.trim() != crate::env::NO_KEY_NEEDED
}

/**
The move from Regular, for an endpoint whose key and address Regular's `.env` held together: the
stored credential for that key at exactly that address, and native's record naming it, so native
Start uses the key there and nowhere else. Nothing when there is no key, when the record is not for
an endpoint, or when it already names another address. Whether anything was written.
*/
pub fn carry_endpoint_key(
    native: &Path,
    base_url: &str,
    api_key: &str,
    remember: &mut dyn FnMut(&Path, &str, &str) -> Result<(), Problem>,
) -> Result<bool, Problem> {
    let base_url = base_url.trim();
    let mut intent = SavedIntent::read(native);
    if base_url.is_empty()
        || !has_endpoint_key(api_key)
        || intent.model != Some(ModelIntent::CompatibleEndpoint)
        || intent
            .compatible_endpoint
            .as_deref()
            .is_some_and(|named| named.trim() != base_url)
    {
        return Ok(false);
    }
    let record = serde_json::to_string(&CompatibleCredential {
        base_url: base_url.to_string(),
        api_key: api_key.trim().to_string(),
    })
    .map_err(|_| Problem::plain("OpenBot could not prepare the endpoint key for saving."))?;
    remember(native, COMPATIBLE_CREDENTIAL, &record)?;
    intent.categories.insert(Category::CompatibleEndpointApiKey);
    intent.compatible_endpoint = Some(base_url.to_string());
    intent.write(native).map_err(|error| {
        Problem::with(
            "OpenBot couldn't keep your AI sign-in.",
            format!("{}: {error}", native.join(FILE).display()),
        )
    })?;
    Ok(true)
}

pub fn compatible_key_from_record(base_url: &str, record: &str) -> Result<String, Problem> {
    let saved = serde_json::from_str::<CompatibleCredential>(record).ok();
    match saved {
        Some(saved) if saved.base_url == base_url.trim() && has_endpoint_key(&saved.api_key) => {
            Ok(saved.api_key)
        }
        _ => Err(Problem::plain(
            "That saved endpoint key is unavailable for this address. Enter its API key again.",
        )),
    }
}

/// Start's credential transaction: protected writes, plan file, durable hints, then legacy purge.
/// On any persistence failure the old .env remains migration input for an explicit retry.
pub fn persist_configuration(
    root: &Path,
    settings: &BTreeMap<String, String>,
    secrets: &BTreeMap<String, String>,
    purge: &BTreeMap<String, String>,
    credential: &ModelCredential,
) -> Result<(), Problem> {
    persist_configuration_with(
        root,
        settings,
        secrets,
        purge,
        credential,
        crate::vault::remember_all,
    )
}

fn persist_configuration_with(
    root: &Path,
    settings: &BTreeMap<String, String>,
    secrets: &BTreeMap<String, String>,
    purge: &BTreeMap<String, String>,
    credential: &ModelCredential,
    remember: impl FnOnce(&Path, &BTreeMap<String, String>) -> Result<(), Problem>,
) -> Result<(), Problem> {
    persist_model_choice_with(root, secrets, credential, remember)?;
    crate::env::write(&root.join(".env"), settings, purge)
        .map_err(|error| Problem::with("OpenBot could not write its settings.", error.to_string()))
}

/**
The part of Start's transaction every way OpenBot runs shares: the connection's credentials in the
credential store, the ChatGPT plan's file, and the record of what was chosen (`SavedIntent`), which
Settings' AI model row and an in-app change read. Regular then writes `.env` (`persist_configuration`);
the native server has no `.env`, and is started with its settings instead.
*/
pub fn persist_model_choice(
    root: &Path,
    secrets: &BTreeMap<String, String>,
    credential: &ModelCredential,
) -> Result<(), Problem> {
    persist_model_choice_with(root, secrets, credential, crate::vault::remember_all)
}

fn persist_model_choice_with(
    root: &Path,
    secrets: &BTreeMap<String, String>,
    credential: &ModelCredential,
    remember: impl FnOnce(&Path, &BTreeMap<String, String>) -> Result<(), Problem>,
) -> Result<(), Problem> {
    let mut scoped_secrets = secrets.clone();
    let record = match credential {
        ModelCredential::Compatible {
            base_url, api_key, ..
        } if has_endpoint_key(api_key) => Some(
            serde_json::to_string(&CompatibleCredential {
                base_url: base_url.trim().to_string(),
                api_key: api_key.trim().to_string(),
            })
            .map_err(|_| {
                Problem::plain("OpenBot could not prepare the endpoint key for saving.")
            })?,
        ),
        _ if SavedIntent::read(root)
            .categories
            .contains(&Category::CompatibleEndpointApiKey) =>
        {
            Some(String::new())
        }
        _ => None,
    };
    if let Some(record) = record {
        scoped_secrets.insert(COMPATIBLE_CREDENTIAL.into(), record);
    }
    remember(root, &scoped_secrets)?;
    crate::env::write_plan_store(root, credential).map_err(|error| {
        Problem::with(
            if crate::env::is_sign_in_not_private(&error) {
                crate::env::SIGN_IN_NOT_PRIVATE
            } else {
                "OpenBot could not save the model sign-in. Try Start again."
            },
            error.to_string(),
        )
    })?;
    let mut intent = SavedIntent::read(root);
    intent.record(secrets, credential);
    intent.write(root).map_err(|error| Problem::with(
        "OpenBot could not record the saved connections. Your previous settings are kept; try Start again.",
        error.to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_root;

    fn fixture(label: &str) -> (std::path::PathBuf, BTreeMap<String, String>, String) {
        let root = temp_root(label);
        std::fs::create_dir_all(&root).unwrap();
        let secrets = BTreeMap::from([
            (
                "INTELLIGENCE_API_KEY".into(),
                "synthetic-intelligence".into(),
            ),
            ("OPENAI_API_KEY".into(), "synthetic-model".into()),
        ]);
        let legacy = "INTELLIGENCE_API_KEY=synthetic-intelligence\nOPENAI_API_KEY=synthetic-model\nCUSTOM=kept\n".to_string();
        std::fs::write(root.join(".env"), &legacy).unwrap();
        (root, secrets, legacy)
    }

    #[test]
    fn missing_malformed_unsupported_and_unexpected_fields_are_unknown() {
        let root = temp_root("unknown-intent");
        std::fs::create_dir_all(&root).unwrap();
        assert!(SavedIntent::read(&root).categories.is_empty());
        for input in [
            "not-json",
            "{}",
            r#"{"version":2,"categories":["intelligence"],"model":null}"#,
            r#"{"version":1,"categories":["unrecognized"],"model":null}"#,
            r#"{"version":1,"categories":["intelligence"],"model":null,"token":"synthetic"}"#,
            r#"{"version":1,"categories":[],"model":{"provider":"openai","token":"synthetic"}}"#,
        ] {
            std::fs::write(root.join(FILE), input).unwrap();
            let unknown = SavedIntent::read(&root);
            assert!(unknown.categories.is_empty());
            assert_eq!(unknown.model, None);
        }
        std::fs::remove_file(root.join(FILE)).unwrap();
        std::fs::create_dir(root.join(FILE)).unwrap();
        assert!(SavedIntent::read(&root).categories.is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn each_persistence_failure_preserves_legacy_input_and_can_be_retried() {
        for failure in ["first-store", "later-store", "plan-file", "metadata"] {
            let (root, secrets, legacy) = fixture(failure);
            let credential = ModelCredential::ChatGptPlan {
                // A Sign in with ChatGPT credential record (`crate::chatgpt_sign_in`).
                store: r#"{"client_id":"oaiapp_synthetic","access_token":"synthetic-access","refresh_token":"synthetic-plan","scopes":["chatgpt.tokens.use.direct"]}"#.into(),
            };
            if failure == "plan-file" {
                std::fs::write(root.join(".langchain"), "synthetic blocker").unwrap();
            }
            if failure == "metadata" {
                std::fs::create_dir(root.join(FILE)).unwrap();
            }
            let mut persisted = BTreeMap::new();
            let mut attempts = 0;
            let problem = persist_configuration_with(
                &root,
                &BTreeMap::new(),
                &secrets,
                &secrets,
                &credential,
                |seen_root, all| {
                    assert_eq!(seen_root, root);
                    crate::vault::remember_all_with(
                        seen_root,
                        all,
                        &mut |store_root, key, value| {
                            assert_eq!(store_root, root);
                            attempts += 1;
                            if (failure == "first-store" && attempts == 1)
                                || (failure == "later-store" && attempts == 2)
                            {
                                return Err(Problem::plain("synthetic protected write refused"));
                            }
                            persisted.insert(key.to_string(), value.to_string());
                            Ok(())
                        },
                        &mut |_, _| panic!("fixture has no deletions"),
                    )
                },
            )
            .expect_err("the selected persistence boundary must fail");
            assert!(!problem.said.is_empty());
            assert_eq!(std::fs::read_to_string(root.join(".env")).unwrap(), legacy);
            assert!(!root.join(FILE).is_file());
            if failure.ends_with("store") {
                assert!(!root.join(crate::env::CHATGPT_STORE_FILE).exists());
            }
            if failure == "plan-file" {
                std::fs::remove_file(root.join(".langchain")).unwrap();
            }
            if failure == "metadata" {
                std::fs::remove_dir(root.join(FILE)).unwrap();
            }
            persist_configuration_with(
                &root,
                &BTreeMap::new(),
                &secrets,
                &secrets,
                &credential,
                |seen_root, all| {
                    assert_eq!(seen_root, root);
                    persisted.extend(all.clone());
                    Ok(())
                },
            )
            .unwrap();
            let written = std::fs::read_to_string(root.join(".env")).unwrap();
            assert!(written.contains("CUSTOM=kept"));
            assert!(!written.contains("synthetic"));
            assert_eq!(
                SavedIntent::read(&root).model,
                Some(ModelIntent::ChatGptPlan)
            );
            assert!(SavedIntent::read(&root)
                .categories
                .contains(&Category::ChatGptPlan));
            assert!(crate::env::saved_chatgpt_plan_store(&root));
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn secure_stage_refusal_preserves_existing_plan_intent_and_legacy_bytes() {
        for failure in ["first-save", "later-save", "delete", "restore-policy"] {
            let (root, mut secrets, legacy) = fixture(failure);
            let credential = ModelCredential::ChatGptPlan {
                store: "synthetic-new-plan".into(),
            };
            let plan = root.join(crate::env::CHATGPT_STORE_FILE);
            std::fs::create_dir_all(plan.parent().unwrap()).unwrap();
            std::fs::write(&plan, "synthetic-original-plan").unwrap();
            std::fs::write(root.join(FILE), "synthetic-original-intent").unwrap();
            if failure == "delete" {
                secrets.insert("ANTHROPIC_API_KEY".into(), String::new());
            }
            let mut attempts = 0;
            let result = persist_configuration_with(
                &root,
                &BTreeMap::new(),
                &secrets,
                &secrets,
                &credential,
                |seen_root, all| {
                    assert_eq!(seen_root, root);
                    crate::vault::remember_all_with(
                        seen_root,
                        all,
                        &mut |store_root, _, _| {
                            assert_eq!(store_root, root);
                            attempts += 1;
                            if failure == "first-save"
                                || failure == "restore-policy"
                                || (failure == "later-save" && attempts == 2)
                            {
                                Err(Problem::plain(format!("synthetic {failure} refusal")))
                            } else {
                                Ok(())
                            }
                        },
                        &mut |store_root, _| {
                            assert_eq!(store_root, root);
                            Err(Problem::plain("synthetic delete refusal"))
                        },
                    )
                },
            );
            assert!(result.is_err(), "{failure}");
            assert_eq!(std::fs::read_to_string(root.join(".env")).unwrap(), legacy);
            assert_eq!(
                std::fs::read_to_string(&plan).unwrap(),
                "synthetic-original-plan"
            );
            assert_eq!(
                std::fs::read_to_string(root.join(FILE)).unwrap(),
                "synthetic-original-intent"
            );
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn persist_configuration_remembers_secrets_under_the_selected_root() {
        let (root, secrets, _) = fixture("selected-root-persist");
        let credential = ModelCredential::OpenAi {
            api_key: "synthetic-openai".into(),
        };
        let mut remembered_root = None;
        let mut remembered = BTreeMap::new();

        persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &credential,
            |seen_root, seen_secrets| {
                remembered_root = Some(seen_root.to_path_buf());
                remembered = seen_secrets.clone();
                Ok(())
            },
        )
        .unwrap();

        assert_eq!(remembered_root.as_deref(), Some(root.as_path()));
        assert_eq!(remembered, secrets);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn successful_reuse_records_only_categories_and_scoped_model_intent_on_restart() {
        for (credential, key, category, model) in [
            (
                ModelCredential::OpenAi {
                    api_key: "synthetic-openai".into(),
                },
                "OPENAI_API_KEY",
                Category::OpenAiApiKey,
                ModelIntent::OpenAiApiKey,
            ),
            (
                ModelCredential::Anthropic {
                    api_key: "synthetic-anthropic".into(),
                },
                "ANTHROPIC_API_KEY",
                Category::AnthropicApiKey,
                ModelIntent::AnthropicApiKey,
            ),
            (
                ModelCredential::ClaudePlan {
                    token: "synthetic-claude".into(),
                },
                "CLAUDE_CODE_OAUTH_TOKEN",
                Category::ClaudePlan,
                ModelIntent::ClaudePlan,
            ),
            (
                ModelCredential::ChatGptPlan {
                    store: "{\"refresh_token\":\"synthetic-chatgpt\"}".into(),
                },
                "",
                Category::ChatGptPlan,
                ModelIntent::ChatGptPlan,
            ),
        ] {
            let root = temp_root("recorded-reuse");
            std::fs::create_dir_all(&root).unwrap();
            let mut secrets = BTreeMap::from([(
                "INTELLIGENCE_API_KEY".into(),
                "synthetic-intelligence".into(),
            )]);
            if !key.is_empty() {
                secrets.insert(key.into(), "synthetic-selected-secret".into());
            }
            persist_configuration_with(
                &root,
                &BTreeMap::new(),
                &secrets,
                &secrets,
                &credential,
                |seen_root, _| {
                    assert_eq!(seen_root, root);
                    Ok(())
                },
            )
            .unwrap();
            let reopened = SavedIntent::read(&root);
            assert_eq!(reopened.model, Some(model));
            assert_eq!(
                reopened.categories,
                BTreeSet::from([Category::Intelligence, category])
            );
            let json = std::fs::read_to_string(root.join(FILE)).unwrap();
            assert!(!json.contains("synthetic"));
            assert!(!json.contains("token"));
            assert!(serde_json::from_str::<SavedIntent>(&json).is_ok());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(
                    std::fs::metadata(root.join(FILE))
                        .unwrap()
                        .permissions()
                        .mode()
                        & 0o777,
                    0o600
                );
                assert_eq!(
                    std::fs::metadata(root.join(crate::env::CHATGPT_STORE_FILE))
                        .unwrap()
                        .permissions()
                        .mode()
                        & 0o777,
                    0o600
                );
            }
            // Losing the protected value later cannot be discovered passively. It remains a hint.
            assert_eq!(SavedIntent::read(&root).model, Some(model));
            let other = temp_root("different-root");
            assert!(SavedIntent::read(&other).categories.is_empty());
            std::fs::remove_dir_all(root).unwrap();
        }
    }
    #[test]
    fn selecting_no_model_clears_the_saved_model_intent() {
        let root = temp_root("clear-model-intent");
        std::fs::create_dir_all(&root).unwrap();
        let mut secrets = BTreeMap::from([
            (
                "INTELLIGENCE_API_KEY".into(),
                "synthetic-intelligence".into(),
            ),
            ("OPENAI_API_KEY".into(), "synthetic-openai".into()),
        ]);

        persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &ModelCredential::OpenAi {
                api_key: "synthetic-openai".into(),
            },
            |seen_root, _| {
                assert_eq!(seen_root, root);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(
            SavedIntent::read(&root).model,
            Some(ModelIntent::OpenAiApiKey)
        );

        secrets.insert("OPENAI_API_KEY".into(), String::new());
        persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &ModelCredential::None,
            |seen_root, _| {
                assert_eq!(seen_root, root);
                Ok(())
            },
        )
        .unwrap();

        let recorded = SavedIntent::read(&root);
        assert_eq!(recorded.model, None);
        assert!(!recorded.categories.contains(&Category::OpenAiApiKey));
        assert!(!recorded.categories.contains(&Category::ChatGptPlan));
        let json = std::fs::read_to_string(root.join(FILE)).unwrap();
        assert!(!json.contains("open-ai-api-key"), "{json}");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn compatible_endpoint_key_does_not_record_an_openai_provider_hint() {
        let (root, secrets, _) = fixture("compatible-intent");
        let credential = ModelCredential::Compatible {
            base_url: "https://synthetic-model.example".into(),
            container_base_url: None,
            api_key: "synthetic-endpoint-key".into(),
            model: "synthetic-model".into(),
        };
        persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &credential,
            |seen_root, _| {
                assert_eq!(seen_root, root);
                Ok(())
            },
        )
        .unwrap();
        let recorded = SavedIntent::read(&root);
        assert_eq!(recorded.model, Some(ModelIntent::CompatibleEndpoint));
        assert!(!recorded.categories.contains(&Category::OpenAiApiKey));
        assert!(recorded.has_compatible_key_for("https://synthetic-model.example"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_partial_first_party_write_cannot_relabel_the_saved_endpoint_key() {
        let (root, mut secrets, _) = fixture("endpoint-partial-provider-switch");
        let endpoint = ModelCredential::Compatible {
            base_url: "https://model.example/v1".into(),
            container_base_url: None,
            api_key: "synthetic-endpoint-key".into(),
            model: "model".into(),
        };
        persist_configuration(&root, &BTreeMap::new(), &secrets, &secrets, &endpoint).unwrap();
        secrets.insert("OPENAI_API_KEY".into(), "synthetic-first-party".into());
        let failure = persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &ModelCredential::OpenAi {
                api_key: "synthetic-first-party".into(),
            },
            |root, _| {
                crate::vault::remember(root, "OPENAI_API_KEY", "synthetic-first-party")?;
                Err(Problem::plain("synthetic interrupted persistence"))
            },
        );
        assert!(failure.is_err());
        assert!(SavedIntent::read(&root).has_compatible_key_for("https://model.example/v1"));
        let record = crate::vault::recall(&root, COMPATIBLE_CREDENTIAL)
            .unwrap()
            .unwrap();
        assert_eq!(
            compatible_key_from_record("https://model.example/v1", &record).unwrap(),
            "synthetic-endpoint-key"
        );
        assert!(compatible_key_from_record("https://other.example/v1", &record).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keyless_and_first_party_choices_retire_the_endpoint_key_hint_and_record() {
        for credential in [
            ModelCredential::Compatible {
                base_url: "https://model.example/v1".into(),
                container_base_url: None,
                api_key: String::new(),
                model: "model".into(),
            },
            ModelCredential::OpenAi {
                api_key: "synthetic-first-party".into(),
            },
            ModelCredential::None,
        ] {
            let (root, secrets, _) = fixture("endpoint-retire");
            let endpoint = ModelCredential::Compatible {
                base_url: "https://model.example/v1".into(),
                container_base_url: None,
                api_key: "synthetic-endpoint-key".into(),
                model: "model".into(),
            };
            persist_configuration(&root, &BTreeMap::new(), &secrets, &secrets, &endpoint).unwrap();
            persist_configuration(&root, &BTreeMap::new(), &secrets, &secrets, &credential)
                .unwrap();
            assert!(!SavedIntent::read(&root).has_compatible_key_for("https://model.example/v1"));
            assert!(crate::vault::recall(&root, COMPATIBLE_CREDENTIAL)
                .unwrap()
                .is_none());
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    #[test]
    fn saved_credentials_remain_recorded_if_later_settings_write_fails() {
        let root = temp_root("post-persistence-settings-failure");
        std::fs::create_dir_all(root.join(".env")).unwrap();
        let secrets =
            BTreeMap::from([("CLAUDE_CODE_OAUTH_TOKEN".into(), "synthetic-claude".into())]);
        let credential = ModelCredential::ClaudePlan {
            token: "synthetic-claude".into(),
        };
        let problem = persist_configuration_with(
            &root,
            &BTreeMap::new(),
            &secrets,
            &secrets,
            &credential,
            |seen_root, _| {
                assert_eq!(seen_root, root);
                Ok(())
            },
        )
        .unwrap_err();
        assert_eq!(problem.said, "OpenBot could not write its settings.");
        assert_eq!(
            SavedIntent::read(&root).model,
            Some(ModelIntent::ClaudePlan)
        );
        assert!(SavedIntent::read(&root)
            .categories
            .contains(&Category::ClaudePlan));
        std::fs::remove_dir_all(root).unwrap();
    }
}
