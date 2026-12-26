/*!
Sending a sync's zip to OpenBot: the import API every app uses for an export (slice 1's
`createAssistantImport`, `uploadAssistantImportPart`, `startAssistantImport`, `getAssistantImport`
under `/api/v2/organizations/{organizationId}/assistant-imports`), with the source named, so the
server reads it with the coding agent's own importer.

`Upload` is what a sync needs of it, so a test can stand in for the server (`Folder`), and another
transport could replace this one without touching the readers.
*/

use super::Source;
use crate::move_to_cloud::Api;
use serde::Deserialize;
use std::time::{Duration, Instant};

/// What an upload brought in, as the server counted it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    /// Conversations added or brought up to date.
    pub conversations: Option<u64>,
    /// Apps to connect again.
    pub reconnect: u32,
}

/// Why an upload didn't go in.
pub const TOO_MANY: &str =
    "OpenBot has taken all the imports it takes today. It will try again later.";

/// The person hasn't said yes to this server, or turned the sync off meanwhile.
pub const NOT_ALLOWED: &str = "Syncing with this OpenBot is off.";

pub trait Upload {
    /// Send one zip as an import from `source`, and wait for it to be imported.
    fn send(&mut self, source: Source, file_name: &str, zip: &[u8]) -> Result<Sent, String>;
}

/// An import as the API answers it: only what the upload reads.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssistantImport {
    id: String,
    status: String,
    part_bytes: u64,
    part_count: u32,
    #[serde(default)]
    received_parts: Vec<u32>,
    #[serde(default)]
    max_file_bytes: Option<u64>,
    #[serde(default)]
    summary: Option<Summary>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Summary {
    conversations: Count,
    #[serde(default)]
    reconnect: Vec<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
struct Count {
    added: u64,
    updated: u64,
}

#[derive(Debug, Deserialize)]
struct ProblemBody {
    #[serde(default)]
    detail: Option<String>,
    #[serde(default)]
    code: Option<String>,
}

/// The import API of the OpenBot the window shows, as the person signed in there.
pub struct ImportApi<'a> {
    pub api: &'a Api,
    /// Whether the person's yes still holds, asked before every request and every retry of one.
    pub allowed: &'a dyn Fn() -> bool,
    /// The longest to wait for an import to finish once its file is in.
    pub patience: Duration,
}

impl<'a> ImportApi<'a> {
    pub fn new(api: &'a Api, allowed: &'a dyn Fn() -> bool) -> Self {
        ImportApi {
            api,
            allowed,
            patience: Duration::from_secs(30 * 60),
        }
    }

    fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        content_type: Option<&'static str>,
        body: Option<Vec<u8>>,
    ) -> Result<AssistantImport, String> {
        if !(self.allowed)() {
            return Err(NOT_ALLOWED.to_owned());
        }
        let (status, answer) =
            self.api
                .exchange(method.clone(), path, content_type, body, self.allowed)?;
        if (200..300).contains(&status) {
            return serde_json::from_slice(&answer).map_err(|error| {
                format!("{method} {path}: answered {status}, unreadable: {error}")
            });
        }
        let problem: Option<ProblemBody> = serde_json::from_slice(&answer).ok();
        if status == 429 {
            return Err(TOO_MANY.to_owned());
        }
        let said = problem
            .as_ref()
            .and_then(|problem| problem.detail.clone())
            .unwrap_or_else(|| format!("OpenBot answered {status}."));
        log::warn!(
            "[agent-sync] {method} {path} refused: {status} {}",
            problem.and_then(|problem| problem.code).unwrap_or_default()
        );
        Err(said)
    }
}

impl Upload for ImportApi<'_> {
    fn send(&mut self, source: Source, file_name: &str, zip: &[u8]) -> Result<Sent, String> {
        let body = serde_json::to_vec(&serde_json::json!({
            "sizeBytes": zip.len(),
            "fileName": file_name,
            "source": source.id(),
        }))
        .map_err(|error| error.to_string())?;
        let created = self.call(
            reqwest::Method::POST,
            "/assistant-imports",
            Some("application/json"),
            Some(body),
        )?;
        if let Some(max) = created.max_file_bytes {
            if zip.len() as u64 > max {
                return Err(format!(
                    "This sync is larger than OpenBot takes in one file ({} MB).",
                    max / 1_000_000
                ));
            }
        }
        let id = created.id.clone();
        let part_bytes = created.part_bytes.max(1) as usize;
        for part in 1..=created.part_count {
            if created.received_parts.contains(&part) {
                continue;
            }
            let from = (part as usize - 1) * part_bytes;
            let to = (from + part_bytes).min(zip.len());
            self.call(
                reqwest::Method::PUT,
                &format!("/assistant-imports/{id}/parts/{part}"),
                Some("application/octet-stream"),
                Some(zip[from..to].to_vec()),
            )?;
        }
        let mut now = self.call(
            reqwest::Method::POST,
            &format!("/assistant-imports/{id}/start"),
            None,
            None,
        )?;
        let deadline = Instant::now() + self.patience;
        loop {
            match now.status.as_str() {
                "imported" => {
                    let summary = now.summary.as_ref();
                    return Ok(Sent {
                        conversations: summary.map(|summary| {
                            summary.conversations.added + summary.conversations.updated
                        }),
                        reconnect: summary.map_or(0, |summary| summary.reconnect.len() as u32),
                    });
                }
                "failed" => {
                    return Err(now
                        .error
                        .unwrap_or_else(|| "OpenBot couldn't import it.".to_owned()))
                }
                _ => {}
            }
            if Instant::now() >= deadline {
                return Err("OpenBot is still importing. It will carry on.".to_owned());
            }
            std::thread::sleep(crate::backoff::jittered(Duration::from_secs(2)));
            now = self.call(
                reqwest::Method::GET,
                &format!("/assistant-imports/{id}"),
                None,
                None,
            )?;
        }
    }
}

/// A stand-in for the server that keeps each zip in a folder, for tests: what the server would
/// have been sent.
pub struct Folder {
    pub dir: std::path::PathBuf,
    pub sent: Vec<std::path::PathBuf>,
}

impl Upload for Folder {
    fn send(&mut self, source: Source, file_name: &str, zip: &[u8]) -> Result<Sent, String> {
        std::fs::create_dir_all(&self.dir).map_err(|error| error.to_string())?;
        let path = self.dir.join(format!(
            "{:03}-{}-{file_name}",
            self.sent.len() + 1,
            source.id()
        ));
        std::fs::write(&path, zip).map_err(|error| error.to_string())?;
        self.sent.push(path);
        Ok(Sent::default())
    }
}
