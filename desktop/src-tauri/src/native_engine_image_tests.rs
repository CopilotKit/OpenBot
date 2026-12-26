//! The engine image's pull, against a registry served on this computer that answers as GHCR does:
//! an anonymous token, an index, a platform manifest, a config and gzip layers, by digest.

use super::*;
use std::collections::HashMap;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

const REPOSITORY: &str = "copilotkit/openbot-agent-crewai";

#[derive(Clone)]
struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

fn ok(body: Vec<u8>) -> Reply {
    Reply {
        status: 200,
        headers: Vec::new(),
        body,
    }
}

fn redirect(to: String) -> Reply {
    Reply {
        status: 307,
        headers: vec![("location".into(), to)],
        body: Vec::new(),
    }
}

/// A registry on 127.0.0.1: it answers each path from `routes` and writes down every path asked.
struct Fake {
    origin: String,
    port: u16,
    routes: Arc<Mutex<HashMap<String, Reply>>>,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Fake {
    fn serve() -> Self {
        use std::io::{BufRead, BufReader};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let routes: Arc<Mutex<HashMap<String, Reply>>> = Arc::default();
        let asked: Arc<Mutex<Vec<String>>> = Arc::default();
        let (served, written) = (routes.clone(), asked.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut first = String::new();
                if reader.read_line(&mut first).is_err() {
                    continue;
                }
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                let target = first.split(' ').nth(1).unwrap_or("/").to_string();
                let path = target.split('?').next().unwrap_or("/").to_string();
                written.lock().unwrap().push(path.clone());
                let reply = served.lock().unwrap().get(&path).cloned().unwrap_or(Reply {
                    status: 404,
                    headers: Vec::new(),
                    body: Vec::new(),
                });
                let mut head = format!(
                    "HTTP/1.1 {} X\r\ncontent-length: {}\r\nconnection: close\r\n",
                    reply.status,
                    reply.body.len()
                );
                for (name, value) in &reply.headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&reply.body);
                let _ = stream.flush();
            }
        });
        Self {
            origin: format!("http://127.0.0.1:{port}"),
            port,
            routes,
            asked,
        }
    }

    fn route(&self, path: impl Into<String>, reply: Reply) {
        self.routes.lock().unwrap().insert(path.into(), reply);
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }

    fn registry(&self) -> Registry {
        Registry {
            base: self.origin.clone(),
            plain_http_origin: Some(self.origin.clone()),
            limits: LIMITS,
            architecture: ARCHITECTURE,
        }
    }
}

fn sha(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex_of(hasher)
}

/// A gzip layer of `files`: a name ending in `/` is a folder.
fn layer(files: &[(&str, &[u8])]) -> Vec<u8> {
    let encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    let mut builder = tar::Builder::new(encoder);
    for (name, body) in files {
        let mut header = tar::Header::new_gnu();
        if name.ends_with('/') {
            header.set_entry_type(tar::EntryType::Directory);
            header.set_mode(0o755);
            header.set_size(0);
        } else {
            header.set_entry_type(tar::EntryType::Regular);
            header.set_mode(0o644);
            header.set_size(body.len() as u64);
        }
        builder.append_data(&mut header, name, *body).unwrap();
    }
    builder.into_inner().unwrap().finish().unwrap()
}

fn long_name() -> String {
    format!("app/{}.py", "a".repeat(120))
}

fn two_layers() -> Vec<Vec<u8>> {
    vec![
        layer(&[
            ("app/", b""),
            ("app/main.py", b"print(1)"),
            ("app/old.py", b"x"),
        ]),
        layer(&[("app/.wh.old.py", b""), (&long_name(), b"long")]),
    ]
}

fn blob_path(hex: &str) -> String {
    format!("/v2/{REPOSITORY}/blobs/sha256:{hex}")
}

fn manifest_path(hex: &str) -> String {
    format!("/v2/{REPOSITORY}/manifests/sha256:{hex}")
}

/// Serve an image of `layers` on `fake`, with `tweak` applied to its manifest and then
/// `tweak_index` to its index before their digests are taken. The pinned image list naming it.
fn publish(
    fake: &Fake,
    layers: &[Vec<u8>],
    tweak: impl FnOnce(&mut serde_json::Value),
    tweak_index: impl FnOnce(&mut serde_json::Value),
) -> String {
    let config = br#"{"architecture":"arm64","os":"linux","config":{
        "Entrypoint":["uvicorn"],"Cmd":["src.main:app","--port","4202"],"WorkingDir":"/app",
        "Env":["PATH=/usr/local/bin:/usr/bin:/bin","PORT=4202","EMPTY=","WITH=an=equals"]}}"#
        .to_vec();
    let mut manifest = serde_json::json!({
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "config": {
            "mediaType": "application/vnd.oci.image.config.v1+json",
            "digest": format!("sha256:{}", sha(&config)),
            "size": config.len(),
        },
        "layers": layers.iter().map(|layer| serde_json::json!({
            "mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
            "digest": format!("sha256:{}", sha(layer)),
            "size": layer.len(),
        })).collect::<Vec<_>>(),
    });
    tweak(&mut manifest);
    let manifest = serde_json::to_vec(&manifest).unwrap();
    let other = if ARCHITECTURE == "arm64" {
        "amd64"
    } else {
        "arm64"
    };
    let mut index = serde_json::json!({
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [
            // An attestation and the other build come first: neither is this computer's.
            {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": format!("sha256:{}", "1".repeat(64)),
                "size": 100,
                "platform": { "os": "unknown", "architecture": "unknown" },
            },
            {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": format!("sha256:{}", "2".repeat(64)),
                "size": 100,
                "platform": { "os": "linux", "architecture": other },
            },
            {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": format!("sha256:{}", sha(&manifest)),
                "size": manifest.len(),
                "platform": { "os": "linux", "architecture": ARCHITECTURE },
            },
        ],
    });
    tweak_index(&mut index);
    let index = serde_json::to_vec(&index).unwrap();
    fake.route("/token", ok(br#"{"token":"anonymous"}"#.to_vec()));
    fake.route(manifest_path(&sha(&index)), ok(index.clone()));
    fake.route(manifest_path(&sha(&manifest)), ok(manifest));
    fake.route(blob_path(&sha(&config)), ok(config));
    for (number, layer) in layers.iter().enumerate() {
        if number == 0 {
            // GHCR hands blobs out from another address: a redirect, followed.
            let cdn = format!("/cdn/{}", sha(layer));
            fake.route(
                blob_path(&sha(layer)),
                redirect(format!("{}{cdn}", fake.origin)),
            );
            fake.route(cdn, ok(layer.clone()));
        } else {
            fake.route(blob_path(&sha(layer)), ok(layer.clone()));
        }
    }
    images_naming(&format!("ghcr.io/{REPOSITORY}@sha256:{}", sha(&index)))
}

fn images_naming(reference: &str) -> String {
    serde_json::json!({
        "version": "v0.0.0",
        "images": { "agent-crewai": { "reference": reference } },
    })
    .to_string()
}

fn cache() -> PathBuf {
    std::env::temp_dir().join(format!("ob-engimg-{}", uuid::Uuid::new_v4().simple()))
}

/// What the cache holds: no partial file and no tar is left by a refused pull.
fn held(cache: &Path) -> Vec<String> {
    fs::read_dir(cache)
        .map(|entries| {
            entries
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default()
}

fn refusal(result: Result<EngineTar, Problem>) -> String {
    result
        .expect_err("the pull was not refused")
        .detail
        .unwrap_or_default()
}

#[test]
fn the_layers_stream_in_order_into_one_tar_the_guest_can_check() {
    let fake = Fake::serve();
    let images = publish(&fake, &two_layers(), |_| {}, |_| {});
    let cache = cache();
    let tar = ensure_in(&cache, Some(&images), "agent-crewai", &fake.registry()).unwrap();

    let bytes = fs::read(&tar.path).unwrap();
    assert_eq!(tar.sha256, sha(&bytes));
    assert_eq!(tar.size, bytes.len() as u64);
    assert_eq!(tar.size % 512, 0);
    // How the image says to run it: Entrypoint then Cmd, WorkingDir, and Env in its order.
    assert_eq!(tar.command, ["uvicorn", "src.main:app", "--port", "4202"]);
    assert_eq!(tar.workdir.as_deref(), Some("/app"));
    let env: Vec<(&str, &str)> = tar
        .env
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    assert_eq!(
        env,
        [
            ("PATH", "/usr/local/bin:/usr/bin:/bin"),
            ("PORT", "4202"),
            ("EMPTY", ""),
            ("WITH", "an=equals")
        ]
    );
    let mut archive = tar::Archive::new(&bytes[..]);
    let names: Vec<String> = archive
        .entries()
        .unwrap()
        .map(|entry| entry.unwrap().path().unwrap().display().to_string())
        .collect();
    assert_eq!(
        names,
        [
            LAYER_MARKER.to_string(),
            "app/".into(),
            "app/main.py".into(),
            "app/old.py".into(),
            LAYER_MARKER.into(),
            "app/.wh.old.py".into(),
            long_name(),
        ]
    );
    // The redirect was followed, on the registry's own (test) origin.
    assert!(fake.asked().iter().any(|path| path.starts_with("/cdn/")));

    // The next start hashes the tar again and asks the registry nothing.
    let asked = fake.asked().len();
    let again = ensure_in(&cache, Some(&images), "agent-crewai", &fake.registry()).unwrap();
    assert_eq!(again, tar);
    assert_eq!(fake.asked().len(), asked);
}

#[test]
fn a_layer_that_is_not_what_its_digest_names_is_refused() {
    let fake = Fake::serve();
    let layers = two_layers();
    let images = publish(&fake, &layers, |_| {}, |_| {});
    // The same length, still a valid gzip (its header's time), but other bytes.
    let mut changed = layers[1].clone();
    changed[4] ^= 1;
    fake.route(blob_path(&sha(&layers[1])), ok(changed));
    let cache = cache();
    let detail = refusal(ensure_in(
        &cache,
        Some(&images),
        "agent-crewai",
        &fake.registry(),
    ));
    assert!(
        detail.contains("not the layer its digest names"),
        "{detail}"
    );
    assert!(held(&cache).is_empty(), "{:?}", held(&cache));
}

#[test]
fn a_layer_or_manifest_of_another_size_than_named_is_refused() {
    let fake = Fake::serve();
    let images = publish(
        &fake,
        &two_layers(),
        |manifest| {
            let size = manifest["layers"][1]["size"].as_u64().unwrap();
            manifest["layers"][1]["size"] = (size + 1).into();
        },
        |_| {},
    );
    let cache = cache();
    let detail = refusal(ensure_in(
        &cache,
        Some(&images),
        "agent-crewai",
        &fake.registry(),
    ));
    assert!(detail.contains("not its size"), "{detail}");
    assert!(held(&cache).is_empty(), "{:?}", held(&cache));

    let fake = Fake::serve();
    let images = publish(
        &fake,
        &two_layers(),
        |_| {},
        |index| {
            let size = index["manifests"][2]["size"].as_u64().unwrap();
            index["manifests"][2]["size"] = (size - 1).into();
        },
    );
    let detail = refusal(ensure_in(
        &cache,
        Some(&images),
        "agent-crewai",
        &fake.registry(),
    ));
    assert!(detail.contains("not its size"), "{detail}");
}

#[test]
fn only_openbot_agent_repositories_on_ghcr_are_pulled() {
    let fake = Fake::serve();
    let digest = "a".repeat(64);
    for reference in [
        format!("ghcr.io/copilotkit/openbot-server@sha256:{digest}"),
        format!("ghcr.io/someone/openbot-agent-crewai@sha256:{digest}"),
        format!("docker.io/copilotkit/openbot-agent-crewai@sha256:{digest}"),
        format!("ghcr.io.example.com/copilotkit/openbot-agent-crewai@sha256:{digest}"),
        format!("ghcr.io/copilotkit/openbot-agent-crewai/../x@sha256:{digest}"),
        "ghcr.io/copilotkit/openbot-agent-crewai:latest".to_string(),
        "ghcr.io/copilotkit/openbot-agent-crewai@sha256:ABC".to_string(),
    ] {
        let detail = refusal(ensure_in(
            &cache(),
            Some(&images_naming(&reference)),
            "agent-crewai",
            &fake.registry(),
        ));
        assert!(
            detail.contains("is not a pinned OpenBot engine image"),
            "{reference}: {detail}"
        );
    }
    assert!(fake.asked().is_empty(), "{:?}", fake.asked());
}

#[test]
fn a_redirect_to_plain_http_is_refused_and_so_is_a_plain_http_registry() {
    let fake = Fake::serve();
    let layers = two_layers();
    let images = publish(&fake, &layers, |_| {}, |_| {});
    // Plain HTTP on another origin than the test's own.
    let elsewhere = format!("http://localhost:{}/elsewhere", fake.port);
    fake.route(blob_path(&sha(&layers[1])), redirect(elsewhere));
    fake.route("/elsewhere", ok(layers[1].clone()));
    let cache = cache();
    let detail = refusal(ensure_in(
        &cache,
        Some(&images),
        "agent-crewai",
        &fake.registry(),
    ));
    assert!(detail.contains("not https"), "{detail}");
    assert!(!fake.asked().contains(&"/elsewhere".to_string()));
    assert!(held(&cache).is_empty(), "{:?}", held(&cache));

    // As GHCR's registry is configured: HTTPS only, so the test's plain HTTP is never asked.
    let fake = Fake::serve();
    let images = publish(&fake, &two_layers(), |_| {}, |_| {});
    let https_only = Registry {
        plain_http_origin: None,
        ..fake.registry()
    };
    let detail = refusal(ensure_in(
        &cache,
        Some(&images),
        "agent-crewai",
        &https_only,
    ));
    assert!(detail.contains("not https"), "{detail}");
    assert!(fake.asked().is_empty(), "{:?}", fake.asked());
}

#[test]
fn a_build_with_no_pinned_image_list_pulls_nothing() {
    let fake = Fake::serve();
    publish(&fake, &two_layers(), |_| {}, |_| {});
    let detail = refusal(ensure_in(&cache(), None, "agent-crewai", &fake.registry()));
    assert!(detail.contains("no pinned image list"), "{detail}");
    // Nor a list that names no image for the engine.
    let none = r#"{"version":"v0.0.0","images":{}}"#;
    let detail = refusal(ensure_in(
        &cache(),
        Some(none),
        "agent-crewai",
        &fake.registry(),
    ));
    assert!(detail.contains("names no agent-crewai image"), "{detail}");
    assert!(fake.asked().is_empty(), "{:?}", fake.asked());

    // A pin that is not the one compiled into this build gives no image list.
    let compiled = crate::deployment::pin_from(r#"{"version":"v1","images":{}}"#, "a").unwrap();
    let other = crate::deployment::pin_from(r#"{"version":"v2","images":{}}"#, "a").unwrap();
    assert_eq!(compiled_images(&other, Some(&compiled)), None);
    assert_eq!(compiled_images(&other, None), None);
    assert_eq!(
        compiled_images(&compiled, Some(&compiled.clone())),
        Some(compiled.images)
    );
    #[cfg(not(openbot_pinned))]
    {
        let detail = ensure_engine_tar(&other, "agent-crewai")
            .expect_err("an ordinary build pulls nothing")
            .detail
            .unwrap_or_default();
        assert!(detail.contains("no pinned image list"), "{detail}");
    }
}

#[test]
fn a_config_env_entry_that_is_not_name_equals_value_is_refused() {
    let refused = run_of(br#"{"config":{"Env":["JUSTANAME"]}}"#).unwrap_err();
    assert!(refused.contains("not NAME=value"), "{refused}");
    let empty = run_of(br#"{"architecture":"arm64"}"#).unwrap();
    assert_eq!(empty, Run::default());
}

#[test]
fn an_image_past_a_limit_is_refused() {
    for (limits, said) in [
        (
            Limits {
                manifest: 64,
                ..LIMITS
            },
            "past the limit of 64 bytes",
        ),
        (
            Limits {
                layers: 1,
                ..LIMITS
            },
            "2 layers, past the limit of 1",
        ),
        (
            Limits {
                layer_bytes: 100,
                ..LIMITS
            },
            "layers are past the limit of 100 bytes",
        ),
        (
            Limits {
                tar: 2048,
                ..LIMITS
            },
            "tar would be past the limit of 2048 bytes",
        ),
    ] {
        let fake = Fake::serve();
        let images = publish(&fake, &two_layers(), |_| {}, |_| {});
        let registry = Registry {
            limits,
            ..fake.registry()
        };
        let cache = cache();
        let detail = refusal(ensure_in(&cache, Some(&images), "agent-crewai", &registry));
        assert!(detail.contains(said), "{said}: {detail}");
        assert!(held(&cache).is_empty(), "{:?}", held(&cache));
    }
}

#[test]
fn after_a_start_only_tars_the_image_list_names_stay_and_partials_go_when_no_pull_runs() {
    let cache = cache();
    fs::create_dir_all(cache.join("a-folder")).unwrap();
    let (crewai, mastra, gone) = ("c".repeat(64), "d".repeat(64), "e".repeat(64));
    let images = serde_json::json!({
        "version": "v0.0.0",
        "images": {
            "agent-crewai": { "reference": format!("ghcr.io/{REPOSITORY}@sha256:{crewai}") },
            "agent-mastra": {
                "reference": format!("ghcr.io/copilotkit/openbot-agent-mastra@sha256:{mastra}")
            },
            "server": { "reference": format!("ghcr.io/copilotkit/openbot@sha256:{gone}") },
        },
    })
    .to_string();
    for hex in [&crewai, &mastra, &gone] {
        fs::write(cache.join(format!("{hex}.tar")), b"tar").unwrap();
        fs::write(cache.join(format!("{hex}.json")), b"{}").unwrap();
    }
    for other in [".partial-1.tar", ".partial-2.json", "notes.txt"] {
        fs::write(cache.join(other), b"x").unwrap();
    }
    let sorted = |cache: &Path| {
        let mut names = held(cache);
        names.sort();
        names
    };
    sweep_in(&cache, &images).unwrap();
    let mut kept = vec![
        format!("{crewai}.json"),
        format!("{crewai}.tar"),
        format!("{mastra}.json"),
        format!("{mastra}.tar"),
        "a-folder".to_string(),
        "notes.txt".to_string(),
    ];
    kept.sort();
    assert_eq!(sorted(&cache), kept);

    // While a pull runs, its partial file stays; once it ended, the next sweep removes it.
    let pulling = Pulling::start(&cache);
    fs::write(cache.join(".partial-3.tar"), b"x").unwrap();
    sweep_in(&cache, &images).unwrap();
    assert!(
        cache.join(".partial-3.tar").exists(),
        "a running pull's file was removed"
    );
    drop(pulling);
    sweep_in(&cache, &images).unwrap();
    assert_eq!(sorted(&cache), kept);

    // A list that cannot be read removes nothing.
    assert!(sweep_in(&cache, "not a list").is_err());
    assert_eq!(sorted(&cache), kept);
}

/// The real thing: `OPENBOT_ENGINE_IMAGE_LIVE_LIST` names a release's `container-images.json`
/// (what a pinned build compiles in), `OPENBOT_ENGINE_IMAGE_LIVE_DIR` an empty folder to pull into.
#[test]
#[ignore = "pulls the real CrewAI image from ghcr.io"]
fn a_real_pull_of_the_pinned_crewai_image_from_ghcr() {
    let list = std::env::var("OPENBOT_ENGINE_IMAGE_LIVE_LIST").expect("name the image list");
    let into =
        PathBuf::from(std::env::var("OPENBOT_ENGINE_IMAGE_LIVE_DIR").expect("name a folder"));
    let images = fs::read_to_string(list).unwrap();
    let started = std::time::Instant::now();
    let tar = ensure_in(&into, Some(&images), "agent-crewai", &Registry::ghcr()).unwrap();
    let pulled = started.elapsed();
    let started = std::time::Instant::now();
    let again = ensure_in(&into, Some(&images), "agent-crewai", &Registry::ghcr()).unwrap();
    let checked = started.elapsed();
    assert_eq!(again, tar);
    assert_eq!(tar.size % 512, 0);
    eprintln!(
        "pulled agent-crewai for linux/{ARCHITECTURE}: tar sha256 {}, {} bytes, in {pulled:?}; \
         checked again in {checked:?}; at {}; command {:?}, workdir {:?}, env names {:?}",
        tar.sha256,
        tar.size,
        tar.path.display(),
        tar.command,
        tar.workdir,
        tar.env
            .iter()
            .map(|(name, _)| name.as_str())
            .collect::<Vec<_>>()
    );
}

#[test]
fn a_tar_that_no_longer_matches_its_record_is_removed_and_pulled_again() {
    let fake = Fake::serve();
    let layers = two_layers();
    let images = publish(&fake, &layers, |_| {}, |_| {});
    let cache = cache();
    let first = ensure_in(&cache, Some(&images), "agent-crewai", &fake.registry()).unwrap();
    let pulls = |fake: &Fake| {
        fake.asked()
            .iter()
            .filter(|path| **path == blob_path(&sha(&layers[1])))
            .count()
    };
    assert_eq!(pulls(&fake), 1);

    let mut bytes = fs::read(&first.path).unwrap();
    bytes[600] ^= 1;
    fs::write(&first.path, &bytes).unwrap();
    let again = ensure_in(&cache, Some(&images), "agent-crewai", &fake.registry()).unwrap();
    assert_eq!(pulls(&fake), 2, "the changed tar was trusted");
    assert_eq!(again, first);
    assert_eq!(sha(&fs::read(&again.path).unwrap()), first.sha256);
}
