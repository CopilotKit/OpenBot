/*!
Keys and tokens a coding agent's MCP configuration holds, removed before anything leaves this
computer.

Hermes (`hermes import-agent`) strips MCP environment variables and headers with secret-looking
names (`*_TOKEN`, `*_API_KEY`, `Authorization`) and lists them in its report, and never reads the
credential files. This does the same, and goes one step further for the two other places a key
sits in an MCP server's entry: the address's query (`?api_key=…`) and the command line
(`--api-key sk-…`, `--token=…`). What is removed is counted, so the person is told; the value is
never logged.

The apps come over as a list to connect again (`ImportedApp`): nothing an app signs in with moves.
*/

use serde_json::{Map, Value};

/// Whether a name (an environment variable, a header, a query parameter, a flag) looks like it
/// holds a secret.
pub fn secret_name(name: &str) -> bool {
    let upper = name
        .trim_start_matches('-')
        .to_ascii_uppercase()
        .replace('-', "_");
    const WORDS: [&str; 15] = [
        "TOKEN",
        "KEY",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "PASS",
        "AUTH",
        "AUTHORIZATION",
        "AUTHENTICATION",
        "CREDENTIAL",
        "COOKIE",
        "SESSION",
        "PRIVATE",
        "BEARER",
        "SIGNATURE",
    ];
    // Whole words of the name only: `KEYBOARD_LAYOUT` and `MONKEY` are not keys, `API_KEY`,
    // `apiKey` and `X-Api-Key` are.
    let words: Vec<String> = split_words(&upper);
    words
        .iter()
        .any(|word| WORDS.contains(&word.as_str()) || word == "APIKEY" || word == "PAT")
}

/// `API_KEY` -> [API, KEY]; `apiKey` (upper-cased already, so split on the original's case
/// elsewhere) stays `APIKEY`, which `secret_name` knows.
fn split_words(upper: &str) -> Vec<String> {
    upper
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Whether a value looks like a key or a token by its shape alone: the prefixes the big providers
/// give theirs, or a long run of letters and digits with no spaces.
pub fn secret_value(value: &str) -> bool {
    let value = value.trim();
    const PREFIXES: [&str; 12] = [
        "sk-",
        "sk_",
        "ghp_",
        "gho_",
        "ghs_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "AKIA",
        "AIza",
        "glpat-",
        "Bearer ",
    ];
    if PREFIXES.iter().any(|prefix| value.starts_with(prefix)) {
        return true;
    }
    value.len() >= 32
        && !value.contains(char::is_whitespace)
        && !value.contains('/')
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '=' | '+'))
        && value.chars().any(|c| c.is_ascii_digit())
        && value.chars().any(|c| c.is_ascii_alphabetic())
}

/// An address with its secret-looking query parameters removed, and how many were.
pub fn clean_url(url: &str) -> (String, u32) {
    let (cleaned, dropped) = clean_query(url);
    // Credentials in the address itself: `https://user:pass@host`.
    if let Some((scheme, rest)) = cleaned.split_once("://") {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
        if let Some((_, host)) = authority.rsplit_once('@') {
            let path = &rest[authority.len()..];
            return (format!("{scheme}://{host}{path}"), dropped + 1);
        }
    }
    (cleaned, dropped)
}

/// An address with its secret-looking query parameters removed, and how many were.
fn clean_query(url: &str) -> (String, u32) {
    let Some((base, query)) = url.split_once('?') else {
        return (url.to_owned(), 0);
    };
    let (query, fragment) = match query.split_once('#') {
        Some((query, fragment)) => (query, Some(fragment)),
        None => (query, None),
    };
    let mut dropped = 0;
    let kept: Vec<&str> = query
        .split('&')
        .filter(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            let secret = secret_name(name) || secret_value(value);
            if secret {
                dropped += 1;
            }
            !secret && !pair.is_empty()
        })
        .collect();
    let mut cleaned = base.to_owned();
    if !kept.is_empty() {
        cleaned.push('?');
        cleaned.push_str(&kept.join("&"));
    }
    if let Some(fragment) = fragment {
        cleaned.push('#');
        cleaned.push_str(fragment);
    }
    (cleaned, dropped)
}

/// A command line with the values of secret-looking flags removed, and a value that is a key by
/// its shape alone: `--api-key sk-…` keeps `--api-key`, `--token=abc` becomes `--token`.
pub fn clean_args(args: &[Value]) -> (Vec<Value>, u32) {
    let mut kept = Vec::with_capacity(args.len());
    let mut dropped = 0;
    let mut skip_next = false;
    for arg in args {
        let Some(text) = arg.as_str() else {
            kept.push(arg.clone());
            continue;
        };
        if skip_next {
            skip_next = false;
            if !text.starts_with('-') {
                dropped += 1;
                continue;
            }
        }
        if let Some((flag, value)) = text.split_once('=') {
            if flag.starts_with('-') && (secret_name(flag) || secret_value(value)) {
                dropped += 1;
                kept.push(Value::String(flag.to_owned()));
                continue;
            }
        }
        if text.starts_with('-') && secret_name(text) {
            kept.push(arg.clone());
            skip_next = true;
            continue;
        }
        if secret_value(text) {
            dropped += 1;
            continue;
        }
        kept.push(arg.clone());
    }
    (kept, dropped)
}

/// One MCP server's entry (Claude Code's `mcpServers`, Cursor's `mcp.json`, Codex's
/// `[mcp_servers.<name>]` read as JSON) with every secret removed: environment variables and
/// headers with secret-looking names or values, a bearer token, the address's secret query, and
/// secret flags on the command line. Anything else an entry holds that isn't one of the fields an
/// app is matched by is left out too: only what names the server travels.
pub fn clean_server(entry: &Value) -> (Value, u32) {
    let Some(entry) = entry.as_object() else {
        return (Value::Object(Map::new()), 0);
    };
    let mut dropped = 0;
    let mut cleaned = Map::new();
    for (field, value) in entry {
        match field.as_str() {
            "type" | "transport" | "command" | "enabled" | "disabled" | "description" | "name" => {
                if let Some(text) = value.as_str() {
                    if secret_value(text) {
                        dropped += 1;
                        continue;
                    }
                }
                cleaned.insert(field.clone(), value.clone());
            }
            "url" | "serverUrl" | "httpUrl" => {
                if let Some(url) = value.as_str() {
                    let (url, removed) = clean_url(url);
                    dropped += removed;
                    cleaned.insert(field.clone(), Value::String(url));
                }
            }
            "args" => {
                if let Some(args) = value.as_array() {
                    let (args, removed) = clean_args(args);
                    dropped += removed;
                    cleaned.insert(field.clone(), Value::Array(args));
                }
            }
            "env" | "headers" | "http_headers" | "env_http_headers" => {
                let Some(map) = value.as_object() else {
                    continue;
                };
                let mut kept = Map::new();
                for (name, value) in map {
                    let shaped = value.as_str().is_some_and(secret_value);
                    if secret_name(name) || shaped {
                        dropped += 1;
                    } else {
                        kept.insert(name.clone(), value.clone());
                    }
                }
                if !kept.is_empty() {
                    cleaned.insert(field.clone(), Value::Object(kept));
                }
            }
            // `bearer_token`, `bearer_token_env_var`, `oauth`, `auth`, `apiKey`, `envFile` and
            // anything unknown: never sent. A field with a secret name counts as dropped.
            other => {
                if secret_name(other) || other.eq_ignore_ascii_case("oauth") {
                    dropped += 1;
                }
            }
        }
    }
    (Value::Object(cleaned), dropped)
}

/// Every server of an `mcpServers` object, cleaned (`clean_server`).
pub fn clean_servers(servers: &Value) -> (Value, u32) {
    let Some(servers) = servers.as_object() else {
        return (Value::Object(Map::new()), 0);
    };
    let mut dropped = 0;
    let mut cleaned = Map::new();
    for (name, entry) in servers {
        let (entry, removed) = clean_server(entry);
        dropped += removed;
        cleaned.insert(name.clone(), entry);
    }
    (Value::Object(cleaned), dropped)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_that_hold_secrets_are_known_by_their_words() {
        for name in [
            "GITHUB_TOKEN",
            "OPENAI_API_KEY",
            "Authorization",
            "x-api-key",
            "apiKey",
            "--api-key",
            "--token",
            "DB_PASSWORD",
            "client_secret",
            "Cookie",
        ] {
            assert!(secret_name(name), "{name}");
        }
        for name in [
            "PATH",
            "NODE_ENV",
            "KEYBOARD",
            "MONKEY_MODE",
            "region",
            "--port",
        ] {
            assert!(!secret_name(name), "{name}");
        }
    }

    #[test]
    fn a_server_keeps_what_names_it_and_loses_every_key() {
        let planted = "sk-test-PLANTED-0000";
        let (cleaned, dropped) = clean_server(&json!({
            "type": "http",
            "url": format!("https://mcp.example.com/sse?api_key={planted}&region=eu"),
            "headers": { "Authorization": format!("Bearer {planted}"), "X-Region": "eu" },
            "env": { "GITHUB_TOKEN": planted, "LOG_LEVEL": "debug", "ODD": planted },
            "command": "npx",
            "args": ["-y", "@modelcontextprotocol/server-github", "--api-key", planted, format!("--token={planted}"), planted],
            "bearer_token": planted,
        }));
        let text = cleaned.to_string();
        assert!(!text.contains("PLANTED"), "{text}");
        assert_eq!(dropped, 8, "{text}");
        assert_eq!(cleaned["url"], "https://mcp.example.com/sse?region=eu");
        assert_eq!(cleaned["headers"], json!({ "X-Region": "eu" }));
        assert_eq!(cleaned["env"], json!({ "LOG_LEVEL": "debug" }));
        assert_eq!(
            cleaned["args"],
            json!([
                "-y",
                "@modelcontextprotocol/server-github",
                "--api-key",
                "--token"
            ])
        );
    }

    #[test]
    fn credentials_in_the_address_itself_go() {
        let (url, dropped) = clean_url("https://me:hunter2@mcp.example.com/mcp");
        assert_eq!(url, "https://mcp.example.com/mcp");
        assert_eq!(dropped, 1);
    }
}
