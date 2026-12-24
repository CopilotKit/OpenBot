/*!
Each Bot's browser profile, its sign-ins, carried from scv1 into scv2 by the move.

WHY HERE. scv1 runs the server it was released with, and no released server's export reads browser
profiles (the server's `moves/workspace.ts`, `browser-profile`, came after). So the move reads them
itself, from scv1's shared computer (the Compose `agent-computer` service, its `/profiles` volume:
`stack::shared_computer_profiles`), once scv1's export is ready, and adds them to the bundle the
same way a newer export writes them: `browser-profile-file` records, which scv2's import already
takes and puts back on each Bot's seat there.

HOW. The bundle's data parts are one gzip stream of records, and a gzip stream may hold several
members one after another, which every reader reads as one. So scv1's own data parts go across
exactly as exported, their sizes and SHA-256s checked as before, and the profiles follow them as a
new member in parts of their own, ending with an `end` record that repeats the counts. Only the
manifest (part 1), which says what the other parts are, is written again: its counts gain
`browser-profiles`, and its `dataParts` the new parts. Nothing in it is signed; the import checks
each part against it.

WHAT. The seats of the person the bundle is for (`<person>~<bot>`, agent-computer's `seatIdFor`),
every regular file in each, except what the server's own profile move leaves behind: Chromium's
locks (`Singleton*`) and anything under a cache folder. A file over 100 MB goes as a
`browser-profile-file-left` record, so the import says it was left.
*/

use std::collections::HashMap;
use std::io::{Read, Write};

use base64::Engine as _;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::move_to_cloud::{Count, Export, Local, Part};

/// The kind the import counts profile files under.
pub const KIND: &str = "browser-profiles";
/// A piece of a file, as the server's export cuts them (`WORKSPACE_PIECE_BYTES`).
const PIECE_BYTES: usize = 4 * 1024 * 1024;
/// The largest file a move carries (`LARGEST_FILE`).
const LARGEST_FILE: u64 = 100 * 1024 * 1024;
/// The largest part (`PART_BYTES`).
const PART_BYTES: usize = 32 * 1024 * 1024;

/// A folder Chromium only ever caches into, wherever in the profile it sits (agent-computer's
/// `profile-move.ts`).
const CACHES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "ShaderCache",
    "GrShaderCache",
    "GraphiteDawnCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "component_crx_cache",
    "extensions_crx_cache",
];

/// Whether a profile file is one a move leaves behind: a lock, or anything under a cache.
pub fn left_behind(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    let name = parts.last().copied().unwrap_or_default();
    name.starts_with("Singleton") || parts.iter().any(|part| CACHES.contains(part))
}

/// What the supervisor and agent-computer allow an id to be: one plain path segment.
fn plain_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.starts_with(|c: char| c.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The profile records for `person`'s seats in a tar of the `/profiles` volume (its top folder,
/// when the tar has one, is `profiles`), and the files and bytes they carry.
pub fn records(tar: impl Read, person: &str) -> Result<(Vec<Value>, u64, u64), String> {
    let mut archive = tar::Archive::new(tar);
    let mut out = Vec::new();
    let (mut files, mut bytes) = (0u64, 0u64);
    let seat_of = format!("{person}~");
    for entry in archive.entries().map_err(|error| error.to_string())? {
        let mut entry = entry.map_err(|error| error.to_string())?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry
            .path()
            .map_err(|error| error.to_string())?
            .to_string_lossy()
            .into_owned();
        let mut parts: Vec<&str> = path
            .split('/')
            .filter(|part| !part.is_empty() && *part != ".")
            .collect();
        if parts.first() == Some(&"profiles") {
            parts.remove(0);
        }
        if parts.len() < 2 || parts.contains(&"..") {
            continue;
        }
        let Some(bot) = parts[0].strip_prefix(&seat_of) else {
            continue;
        };
        if !plain_id(bot) {
            continue;
        }
        let inside = parts[1..].join("/");
        if left_behind(&inside) {
            continue;
        }
        let size = entry.header().size().map_err(|error| error.to_string())?;
        if size > LARGEST_FILE {
            out.push(json!({
                "t": "browser-profile-file-left",
                "botId": bot,
                "path": inside,
                "bytes": size,
            }));
            continue;
        }
        let mut data = Vec::with_capacity(size as usize);
        entry
            .read_to_end(&mut data)
            .map_err(|error| error.to_string())?;
        let mut offset = 0usize;
        loop {
            let end = (offset + PIECE_BYTES).min(data.len());
            out.push(json!({
                "t": "browser-profile-file",
                "botId": bot,
                "path": inside,
                "offset": offset,
                "data": base64::engine::general_purpose::STANDARD.encode(&data[offset..end]),
                "last": end == data.len(),
            }));
            offset = end;
            if offset >= data.len() {
                break;
            }
        }
        files += 1;
        bytes += data.len() as u64;
    }
    Ok((out, files, bytes))
}

/// The bundle with the profiles added: part 1 written again, and the new data parts after scv1's.
#[derive(Debug)]
pub struct Extended {
    pub manifest: Vec<u8>,
    pub parts: Vec<(Part, Vec<u8>)>,
    pub files: u64,
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/**
The manifest (part 1's bytes) with `tar`'s profiles for the bundle's person added, and the parts that
carry them. None when there is no profile to carry, and the bundle goes as it is.
*/
pub fn extend(manifest: &[u8], tar: impl Read) -> Result<Option<Extended>, String> {
    let mut manifest: Value = serde_json::from_slice(manifest)
        .map_err(|error| format!("the export's manifest isn't readable: {error}"))?;
    let person = manifest["sourcePersonId"]
        .as_str()
        .ok_or("the export's manifest names no person")?
        .to_owned();
    let (records, files, bytes) = records(tar, &person)?;
    if records.is_empty() {
        return Ok(None);
    }
    let counts = manifest["counts"]
        .as_array_mut()
        .ok_or("the export's manifest has no counts")?;
    counts.retain(|count| count["kind"] != KIND);
    counts.push(json!({ "kind": KIND, "count": files, "bytes": bytes }));
    let counts = Value::Array(counts.clone());

    let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    for record in records
        .iter()
        .chain(std::iter::once(&json!({ "t": "end", "counts": counts })))
    {
        serde_json::to_writer(&mut gzip, record).map_err(|error| error.to_string())?;
        gzip.write_all(b"\n").map_err(|error| error.to_string())?;
    }
    let stream = gzip.finish().map_err(|error| error.to_string())?;

    let data_parts = manifest["dataParts"]
        .as_array_mut()
        .ok_or("the export's manifest lists no data parts")?;
    let last = data_parts
        .iter()
        .filter_map(|part| part["number"].as_u64())
        .max()
        .unwrap_or(1) as u32;
    let mut parts = Vec::new();
    for (number, slice) in (last + 1..).zip(stream.chunks(PART_BYTES)) {
        let part = Part {
            number,
            bytes: slice.len() as u64,
            sha256: sha256(slice),
        };
        data_parts.push(json!({
            "number": part.number,
            "bytes": part.bytes,
            "sha256": part.sha256,
        }));
        parts.push((part, slice.to_vec()));
    }
    Ok(Some(Extended {
        manifest: serde_json::to_vec(&manifest).map_err(|error| error.to_string())?,
        parts,
        files,
    }))
}

/**
scv1's export, with each Bot's browser profile added once it is ready (`extend`). `read` gives the
tar of scv1's `/profiles`, as a reader (`stack::ProfilesTar` reads it from a file); it runs once,
after the export, so the export finds scv1's computer as it left it. Every other part is scv1's own,
downloaded and checked as exported.
*/
pub struct WithProfiles<L, R> {
    pub inner: L,
    pub read: R,
    added: Option<(Vec<Part>, Vec<Count>)>,
    held: HashMap<u32, Vec<u8>>,
}

impl<L, R> WithProfiles<L, R> {
    pub fn new(inner: L, read: R) -> Self {
        Self {
            inner,
            read,
            added: None,
            held: HashMap::new(),
        }
    }
}

impl<L: Local, T: Read, R: FnMut() -> Result<T, String>> WithProfiles<L, R> {
    fn whole(&mut self, id: &str, part: &Part) -> Result<Vec<u8>, String> {
        let mut bytes = Vec::new();
        while (bytes.len() as u64) < part.bytes {
            let more = self.inner.download(id, part.number, bytes.len() as u64)?;
            if more.is_empty() {
                return Err(format!("part {} stopped arriving", part.number));
            }
            bytes.extend_from_slice(&more);
        }
        if !sha256(&bytes).eq_ignore_ascii_case(&part.sha256) {
            return Err(format!("part {} arrived damaged", part.number));
        }
        Ok(bytes)
    }

    fn add(&mut self, export: &Export) -> Result<(Vec<Part>, Vec<Count>), String> {
        let unchanged = (export.parts.clone(), export.counts.clone());
        let Some(first) = export.parts.iter().find(|part| part.number == 1).cloned() else {
            return Ok(unchanged);
        };
        let manifest = self.whole(&export.id, &first)?;
        let tar = (self.read)().map_err(|error| {
            format!("OpenBot couldn't read the earlier OpenBot's browser sign-ins: {error}")
        })?;
        let Some(extended) = extend(&manifest, tar)? else {
            // Listed at 0: the move removes the earlier OpenBot only once its saved sign-ins were
            // counted and compared (`move_to_cloud::SAME_COMPUTER_ARRIVES`).
            let (parts, mut counts) = unchanged;
            counts.retain(|count| count.kind != KIND);
            counts.push(Count {
                kind: KIND.to_owned(),
                count: 0,
            });
            return Ok((parts, counts));
        };
        let mut parts: Vec<Part> = export
            .parts
            .iter()
            .filter(|part| part.number != 1)
            .cloned()
            .collect();
        parts.insert(
            0,
            Part {
                number: 1,
                bytes: extended.manifest.len() as u64,
                sha256: sha256(&extended.manifest),
            },
        );
        self.held.insert(1, extended.manifest);
        for (part, bytes) in extended.parts {
            self.held.insert(part.number, bytes);
            parts.push(part);
        }
        let mut counts = export.counts.clone();
        counts.retain(|count| count.kind != KIND);
        counts.push(Count {
            kind: KIND.to_owned(),
            count: extended.files,
        });
        Ok((parts, counts))
    }
}

impl<L: Local, T: Read, R: FnMut() -> Result<T, String>> Local for WithProfiles<L, R> {
    fn estimate(&mut self) -> Result<crate::move_to_cloud::Estimate, String> {
        self.inner.estimate()
    }

    fn create_export(
        &mut self,
        recipient_key: Option<&Value>,
        include_model_keys: bool,
    ) -> Result<Export, String> {
        self.inner.create_export(recipient_key, include_model_keys)
    }

    fn export(&mut self, id: &str) -> Result<Export, String> {
        let mut export = self.inner.export(id)?;
        if export.status != "ready" {
            return Ok(export);
        }
        if self.added.is_none() {
            self.added = Some(self.add(&export)?);
        }
        let (parts, counts) = self.added.clone().unwrap_or_default();
        export.parts = parts;
        export.counts = counts;
        Ok(export)
    }

    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        match self.held.get(&part) {
            Some(bytes) => Ok(bytes.get(from as usize..).unwrap_or_default().to_vec()),
            None => self.inner.download(id, part, from),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::MultiGzDecoder;

    fn tar_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (path, data) in files {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o600);
            header.set_cksum();
            builder.append_data(&mut header, path, *data).unwrap();
        }
        builder.into_inner().unwrap()
    }

    fn gzip(text: &str) -> Vec<u8> {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gzip.write_all(text.as_bytes()).unwrap();
        gzip.finish().unwrap()
    }

    /// scv1's export, as its server answers: a manifest and one data part.
    struct Scv1 {
        parts: HashMap<u32, Vec<u8>>,
    }

    impl Local for Scv1 {
        fn estimate(&mut self) -> Result<crate::move_to_cloud::Estimate, String> {
            Err("not asked".into())
        }
        fn create_export(&mut self, _: Option<&Value>, _: bool) -> Result<Export, String> {
            Err("not asked".into())
        }
        fn export(&mut self, id: &str) -> Result<Export, String> {
            let mut parts: Vec<Part> = self
                .parts
                .iter()
                .map(|(number, bytes)| Part {
                    number: *number,
                    bytes: bytes.len() as u64,
                    sha256: sha256(bytes),
                })
                .collect();
            parts.sort_by_key(|part| part.number);
            Ok(Export {
                id: id.to_owned(),
                status: "ready".into(),
                parts,
                counts: vec![Count {
                    kind: "bots".into(),
                    count: 1,
                }],
                reconnect: Vec::new(),
                carried: Vec::new(),
                progress: None,
                error: None,
            })
        }
        fn download(&mut self, _: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
            Ok(self.parts[&part][from as usize..].to_vec())
        }
    }

    /**
    The person's Bot's cookies cross with the move, beside scv1's own data parts, which go across
    byte for byte as exported; another person's seat, Chromium's locks and its caches stay.
    */
    #[test]
    fn a_bots_browser_sign_ins_move_beside_scv1s_own_parts() {
        let data = gzip("{\"t\":\"row\",\"table\":\"agents\",\"row\":{\"id\":\"bot1\"}}\n{\"t\":\"end\",\"counts\":[{\"kind\":\"bots\",\"count\":1}]}\n");
        let manifest = serde_json::to_vec(&json!({
            "format": "openbot-move",
            "formatVersion": 1,
            "bundleId": "b",
            "sourceId": "s",
            "sourcePersonId": "ada",
            "createdAt": "2026-12-22T00:00:00Z",
            "counts": [{ "kind": "bots", "count": 1 }],
            "reconnect": [],
            "includesModelKeys": false,
            "dataParts": [{ "number": 2, "bytes": data.len(), "sha256": sha256(&data) }],
        }))
        .unwrap();
        let tar = tar_of(&[
            ("profiles/ada~bot1/Default/Cookies", b"scv1move=kept"),
            ("profiles/ada~bot1/Local State", b"{}"),
            ("profiles/ada~bot1/SingletonLock", b"x"),
            ("profiles/ada~bot1/Default/Cache/data_0", b"cached"),
            ("profiles/bo~bot1/Default/Cookies", b"not ada's"),
        ]);
        let scv1 = Scv1 {
            parts: HashMap::from([(1, manifest), (2, data.clone())]),
        };
        let mut reads = 0;
        let mut local = WithProfiles::new(scv1, || {
            reads += 1;
            Ok(std::io::Cursor::new(tar.clone()))
        });

        let export = local.export("e").unwrap();
        local.export("e").unwrap();

        // scv1's data part is the one it exported; the profiles come in a part after it.
        assert_eq!(export.parts[1].number, 2);
        assert_eq!(export.parts[1].sha256, sha256(&data));
        assert_eq!(local.download("e", 2, 0).unwrap(), data);
        assert_eq!(export.parts.len(), 3);
        assert!(export.counts.contains(&Count {
            kind: KIND.into(),
            count: 2
        }));

        // Part 1 says what every part is, and what they hold.
        let first = local.download("e", 1, 0).unwrap();
        assert_eq!(sha256(&first), export.parts[0].sha256);
        let manifest: Value = serde_json::from_slice(&first).unwrap();
        assert_eq!(manifest["dataParts"][1]["number"], 3);
        assert_eq!(manifest["dataParts"][1]["sha256"], export.parts[2].sha256);
        assert!(manifest["counts"]
            .as_array()
            .unwrap()
            .contains(&json!({ "kind": KIND, "count": 2, "bytes": 15 })));

        // Read as the import reads the data parts: one stream, every member.
        let mut stream = data.clone();
        stream.extend(local.download("e", 3, 0).unwrap());
        let mut text = String::new();
        MultiGzDecoder::new(&stream[..])
            .read_to_string(&mut text)
            .unwrap();
        let records: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let profile: Vec<&Value> = records
            .iter()
            .filter(|record| record["t"] == "browser-profile-file")
            .collect();
        assert_eq!(profile.len(), 2);
        assert_eq!(profile[0]["botId"], "bot1");
        assert_eq!(profile[0]["path"], "Default/Cookies");
        assert_eq!(profile[0]["last"], true);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(profile[0]["data"].as_str().unwrap())
                .unwrap(),
            b"scv1move=kept"
        );
        assert_eq!(profile[1]["path"], "Local State");
        assert_eq!(records.last().unwrap()["t"], "end");
        drop(local);
        assert_eq!(reads, 1);
    }

    #[test]
    fn no_profile_leaves_the_bundle_as_scv1_exported_it() {
        let manifest = br#"{"sourcePersonId":"ada","counts":[],"dataParts":[]}"#;
        let tar = tar_of(&[("profiles/bo~bot1/Default/Cookies", b"x")]);
        assert!(extend(manifest, &tar[..]).unwrap().is_none());
    }
}
