/*!
The files behind scv1's records (`scv1_records`): what its local Platform keeps in its file storage and
no move carries, such as a recording's screenshots and voice notes, and the material skills were
learned from. Saved in the same copy, in the folder `files`, with `files.csv` naming where each came
from.

Everything in the storage is saved but the stored conversation transcripts (`MOVED`), which the move
carries: some too much is fine, too little isn't.

FAIL CLOSED, as the tables. The storage lists what it holds, sends all of it in one answer, and lists
it again: a file that is missing, shorter or longer than listed, a storage that changed meanwhile or one
that can't be read is no copy.
*/

use std::collections::{BTreeMap, BTreeSet};
use std::io::{BufReader, Read, Write};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

use crate::engine::Address;
use crate::scv1_records::{finished_file, private_folder, started_file};

/// The folder of the copy the files are in.
const FOLDER: &str = "files";
/// The table of them, beside the other tables.
pub const INDEX: &str = "files.csv";

/// What the move carries itself, by the start of its name in its bucket: conversation transcripts.
/// One that a saved table names is saved all the same.
const MOVED: &[&str] = &["thread-transcripts/"];

/// How long one list may take.
const LISTED_WITHIN: Duration = Duration::from_secs(5 * 60);
/// How long all files together may take: years of recordings on a slow disk.
const SENT_WITHIN: Duration = Duration::from_secs(12 * 60 * 60);
/// How long nothing at all may come before the storage is taken for stuck.
const SILENT_FOR: Duration = Duration::from_secs(10 * 60);

/// Reads what the storage sends, to its end.
pub type Take = Box<dyn FnOnce(&mut dyn Read) -> Result<(), String> + Send>;

/// The file storage of scv1's local Platform.
pub trait Storage {
    /// What it holds, as `LIST` prints it. None when this Platform has no file storage of its own.
    fn list(&mut self) -> Result<Option<String>, String>;
    /// The files `names` names, a line each, in that order, given to `take` as `SEND` prints them.
    fn send(&mut self, names: Vec<u8>, take: Take) -> Result<(), String>;
}

/// What was saved.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Saved {
    pub files: usize,
    /// How many files the saved tables name that the storage doesn't have.
    pub missing: usize,
}

/// Every file of `storage` saved in the copy `at`, complete. `named`: the files the saved tables name.
pub fn save(
    at: &Path,
    storage: &mut dyn Storage,
    named: &BTreeSet<String>,
) -> Result<Saved, String> {
    let Some(listing) = storage.list()? else {
        if named.is_empty() {
            return Ok(Saved::default());
        }
        return Err("its records name files, and it has no file storage to read".to_owned());
    };
    let held = listed(&listing)?;
    let keys: BTreeSet<&str> = held.keys().map(|path| key_of(path)).collect();
    let missing = named
        .iter()
        .filter(|key| !keys.contains(key.as_str()))
        .count();
    if missing > 0 {
        log::warn!("[scv1 move] {missing} files its records name aren't in its file storage");
    }
    let wanted: BTreeMap<String, u64> = held
        .iter()
        .filter(|(path, _)| {
            let key = key_of(path);
            named.contains(key) || !MOVED.iter().any(|start| key.starts_with(start))
        })
        .map(|(path, size)| (path.clone(), *size))
        .collect();
    let files = wanted.len();
    log::info!(
        "[scv1 move] its file storage holds {} files, {files} to save",
        held.len()
    );
    if files > 0 {
        private_folder(&at.join(FOLDER)).map_err(|error| error.to_string())?;
        let mut names = String::new();
        for path in wanted.keys() {
            names.push_str(path);
            names.push('\n');
        }
        let copy = at.to_owned();
        storage.send(
            names.into_bytes(),
            Box::new(move |from: &mut dyn Read| taken(from, &copy, &wanted)),
        )?;
    }
    let after = storage.list()?.ok_or("its file storage went away")?;
    if listed(&after)? != held {
        return Err("its file storage changed while it was copied".to_owned());
    }
    Ok(Saved { files, missing })
}

/// A file's name in its bucket, of `<bucket>/<name>`.
fn key_of(path: &str) -> &str {
    path.split_once('/').map_or("", |(_, key)| key)
}

/// Each file in `listing` (`LIST`) as `<bucket>/<name>`, with its size. Err unless the list is whole.
fn listed(listing: &str) -> Result<BTreeMap<String, u64>, String> {
    let mut held = BTreeMap::new();
    for each in serde_json::Deserializer::from_str(listing).into_iter::<serde_json::Value>() {
        let each = each.map_err(|error| format!("the list of its files can't be read: {error}"))?;
        match each["status"].as_str() {
            Some("success") => {}
            Some("end") => return Ok(held),
            _ => return Err("its file storage couldn't list its files".to_owned()),
        }
        let (Some(path), Some(size)) = (each["key"].as_str(), each["size"].as_u64()) else {
            return Err("its file storage listed a file that can't be read".to_owned());
        };
        // A folder's own mark holds nothing.
        if path.ends_with('/') && size == 0 {
            continue;
        }
        // The names are sent a line each.
        if key_of(path).is_empty() || path.ends_with('/') || path.contains(['\n', '\0']) {
            return Err("its file storage holds a file whose name can't be asked for".to_owned());
        }
        held.insert(path.to_owned(), size);
    }
    Err("the list of its files stopped in the middle".to_owned())
}

/// Every file of `wanted`, as `SEND` prints them in that order, written to the copy `at`, then the
/// table of them.
fn taken(from: &mut dyn Read, at: &Path, wanted: &BTreeMap<String, u64>) -> Result<(), String> {
    let text = |error: std::io::Error| error.to_string();
    let folder = at.join(FOLDER);
    let mut from = BufReader::new(from);
    let mut table = "file,bucket,name in the storage,bytes,content type\n".to_owned();
    for (number, (path, size)) in wanted.iter().enumerate() {
        expect(&mut from, &format!("object {path}\n"))?;
        let mut head = Vec::new();
        from.by_ref()
            .take(HEAD.min(*size))
            .read_to_end(&mut head)
            .map_err(text)?;
        let key = key_of(path);
        let kind = kind(key, &head);
        let name = name(number + 1, key, kind);
        let (mut file, partial) = started_file(&folder, &name).map_err(text)?;
        file.write_all(&head).map_err(text)?;
        let begun = head.len() as u64;
        let rest = std::io::copy(&mut from.by_ref().take(*size - begun), &mut file);
        if begun + rest.map_err(text)? != *size {
            return Err(STOPPED.to_owned());
        }
        expect(&mut from, &format!("\nsaved {path}\n"))?;
        finished_file(file, &partial, &folder.join(&name)).map_err(text)?;
        let bucket = &path[..path.len() - key.len() - 1];
        table.push_str(&format!(
            "{FOLDER}/{name},{},{},{size},{}\n",
            quoted(bucket),
            quoted(key),
            kind.map_or("", |(_, content_type)| content_type)
        ));
    }
    expect(&mut from, "end\n")?;
    crate::scv1_move::sync_folder(&folder).map_err(text)?;
    let (mut file, partial) = started_file(at, INDEX).map_err(text)?;
    file.write_all(table.as_bytes()).map_err(text)?;
    finished_file(file, &partial, &at.join(INDEX)).map_err(text)
}

const STOPPED: &str = "its files stopped coming before the last one";

/// Exactly `words` next in `from`: a file longer or shorter than listed never is followed by them.
fn expect(from: &mut impl Read, words: &str) -> Result<(), String> {
    let mut read = vec![0; words.len()];
    from.read_exact(&mut read).map_err(|error| {
        if error.kind() == std::io::ErrorKind::UnexpectedEof {
            STOPPED.to_owned()
        } else {
            error.to_string()
        }
    })?;
    if read == words.as_bytes() {
        Ok(())
    } else {
        Err("a file of its storage isn't as long as it was listed".to_owned())
    }
}

/// A value of a CSV file.
fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

/// How many of a file's first bytes say what it is (`kind`).
const HEAD: u64 = 12;

/// The kinds of file an app opens by its ending, each with its content type.
const KINDS: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("webm", "video/webm"),
    ("mp4", "application/mp4"),
    ("m4a", "audio/mp4"),
    ("wav", "audio/wav"),
    ("flac", "audio/flac"),
    ("ogg", "audio/ogg"),
    ("mp3", "audio/mpeg"),
    ("pdf", "application/pdf"),
    ("gz", "application/gzip"),
    ("zip", "application/zip"),
    ("zst", "application/zstd"),
    ("json", "application/json"),
    ("jsonl", "application/x-ndjson"),
    ("ndjson", "application/x-ndjson"),
    ("csv", "text/csv"),
    ("md", "text/markdown"),
    ("txt", "text/plain"),
];

/// A file's kind: by its first bytes, which most have no ending beside, else by its name's ending.
fn kind(key: &str, head: &[u8]) -> Option<(&'static str, &'static str)> {
    let known = |ending: &str| KINDS.iter().copied().find(|(known, _)| *known == ending);
    let starts = |bytes: &[u8]| head.starts_with(bytes);
    let then = |bytes: &[u8]| head.get(8..).is_some_and(|rest| rest.starts_with(bytes));
    let by_bytes = if starts(b"\x89PNG") {
        "png"
    } else if starts(b"\xff\xd8\xff") {
        "jpg"
    } else if starts(b"GIF8") {
        "gif"
    } else if starts(b"RIFF") && then(b"WEBP") {
        "webp"
    } else if starts(b"RIFF") && then(b"WAVE") {
        "wav"
    } else if starts(b"\x1a\x45\xdf\xa3") {
        "webm"
    } else if head.get(4..8) == Some(&b"ftyp"[..]) {
        if then(b"M4A") {
            "m4a"
        } else {
            "mp4"
        }
    } else if starts(b"fLaC") {
        "flac"
    } else if starts(b"OggS") {
        "ogg"
    } else if starts(b"ID3") {
        "mp3"
    } else if starts(b"%PDF") {
        "pdf"
    } else if starts(b"\x1f\x8b") {
        "gz"
    } else if starts(b"PK\x03\x04") {
        "zip"
    } else if starts(b"\x28\xb5\x2f\xfd") {
        "zst"
    } else {
        ""
    };
    known(by_bytes)
        .or_else(|| {
            let (_, ending) = key.rsplit('/').next()?.rsplit_once('.')?;
            known(&ending.to_ascii_lowercase())
        })
        .or_else(|| {
            matches!(head.first(), Some(b'{' | b'['))
                .then(|| known("json"))
                .flatten()
        })
}

/**
The name here of the file `key`, the `number`th. The number comes first, so no two are the same in any
case and none is one Windows keeps for itself. After it comes the end of the key in ASCII letters,
digits, `-` and `_` alone, so a name never leads out of its folder, and the ending only of a kind we
know.
*/
fn name(number: usize, key: &str, kind: Option<(&str, &str)>) -> String {
    /// The most of a key its name here keeps.
    const KEPT: usize = 40;
    let ending = kind.map_or(String::new(), |(ending, _)| format!(".{ending}"));
    let parts: Vec<&str> = key.rsplitn(3, '/').take(2).collect();
    let end: String = parts
        .iter()
        .rev()
        .copied()
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '.' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let end = end.strip_suffix(ending.as_str()).unwrap_or(&end);
    let end = end.replace('.', "-");
    format!(
        "{number:06}-{}{ending}",
        &end[end.len().saturating_sub(KEPT)..]
    )
}

/// The workload the storage is, and the volume claim it keeps its files on.
const WORKLOAD: &str = "cpki-local-object-storage";
const POD: &str = "cpki-local-object-storage-0";
const CLAIM: &str = "data-cpki-local-object-storage-0";

/**
Signed in to the storage inside its own container, with the login the container was given, in a
variable or a file. `mc` reads the login from its standard input, so it is on no command line, and
keeps it in a folder deleted as the script ends.
*/
const SIGN_IN: &str = r#"user="${MINIO_ROOT_USER:-${MINIO_ACCESS_KEY:-}}"
pw="${MINIO_ROOT_PASSWORD:-${MINIO_SECRET_KEY:-}}"
if [ -z "$user" ] && [ -r "${MINIO_ROOT_USER_FILE:-}" ]; then user="$(cat "$MINIO_ROOT_USER_FILE")"; fi
if [ -z "$pw" ] && [ -r "${MINIO_ROOT_PASSWORD_FILE:-}" ]; then pw="$(cat "$MINIO_ROOT_PASSWORD_FILE")"; fi
dir="/tmp/openbot-records-$$"
trap 'rm -rf "$dir"' EXIT
trap 'exit 1' HUP INT TERM
printf '%s\n%s\n' "$user" "$pw" | mc --config-dir "$dir" alias set --api S3v4 saved http://127.0.0.1:9000 >/dev/null 2>&1 || {
  echo "its file storage took no sign-in" >&2
  exit 3
}
"#;

/// Every file of every bucket, a JSON value each (`key`, `<bucket>/<name>`, and `size`), then the
/// value that says the list is whole.
const LIST: &str = r#"mc --config-dir "$dir" ls --recursive --json saved/ || exit 4
printf '{"status":"end"}\n'
"#;

/// Each file named on standard input: its name, its bytes, its name again. Then `end`.
const SEND: &str = r#"while IFS= read -r object; do
  printf 'object %s\n' "$object" || exit 5
  mc --config-dir "$dir" cat "saved/$object" </dev/null || exit 4
  printf '\nsaved %s\n' "$object" || exit 5
done
printf 'end\n'
"#;

/// The storage while it runs, asked through the node of its cluster (`k3d-<stack>-server-0`).
pub struct Running<'a> {
    pub engine: &'a Address,
    /// Its local Platform's stack.
    pub stack: &'a str,
}

impl Running<'_> {
    fn node(&self) -> String {
        format!("k3d-{}-server-0", self.stack)
    }

    /// `script` run in the storage's container, signed in. `input`: it reads its standard input.
    fn in_pod(&self, script: &str, input: bool) -> Command {
        let open: &[&str] = if input { &["-i"] } else { &[] };
        let mut command = self.engine.command();
        command
            .arg("exec")
            .args(open)
            .arg(self.node())
            .args(["kubectl", "exec"])
            .args(open)
            .args(["-n", "default", POD, "--", "sh", "-c"])
            .arg(format!("{SIGN_IN}{script}"));
        command
    }

    fn answer(&self, mut command: Command) -> Result<String, String> {
        let output = crate::quiet::output_within(&mut command, LISTED_WITHIN)
            .map_err(|error| error.to_string())?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            let said = crate::quiet::said(&output.stderr);
            Err(format!("its file storage: {said}"))
        }
    }

    /// Whether this Platform has the storage. Its volume alone is files nothing can read.
    fn there(&self) -> Result<bool, String> {
        let mut command = self.engine.command();
        command
            .args(["exec", &self.node(), "kubectl", "get", "-n", "default"])
            .args(["statefulsets,persistentvolumeclaims", "-o", "name"]);
        let answer = self.answer(command)?;
        let has = |kind: &str, name: &str| {
            answer
                .lines()
                .filter_map(|line| line.trim().split_once('/'))
                .any(|(of, named)| of.starts_with(kind) && named == name)
        };
        if has("statefulset", WORKLOAD) {
            return Ok(true);
        }
        if has("persistentvolumeclaim", CLAIM) {
            return Err("its file storage is gone and its volume isn't".to_owned());
        }
        Ok(false)
    }

    /// Whether the storage lists its files now, or this Platform has none: for a start to wait on.
    pub fn ready(&mut self) -> Result<(), String> {
        match self.list()? {
            Some(listing) => listed(&listing).map(|_| ()),
            None => Ok(()),
        }
    }
}

impl Storage for Running<'_> {
    fn list(&mut self) -> Result<Option<String>, String> {
        if !self.there()? {
            return Ok(None);
        }
        self.answer(self.in_pod(LIST, false)).map(Some)
    }

    fn send(&mut self, names: Vec<u8>, take: Take) -> Result<(), String> {
        let command = self.in_pod(SEND, true);
        crate::quiet::output_read_within(command, names, SENT_WITHIN, SILENT_FOR, take)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A storage that holds `files`, each by `<bucket>/<name>`, and prints as `LIST` and `SEND` do.
    #[derive(Clone, Default)]
    pub(crate) struct Holds {
        pub files: Vec<(&'static str, &'static [u8])>,
        /// Its answer ends after so many bytes, as when its container ends.
        pub cut: Option<usize>,
        /// Each file is listed so much longer than it is.
        pub listed_longer: usize,
        /// A file more is there from the second list on.
        pub grows: bool,
        /// It doesn't answer.
        pub silent: bool,
        pub lists: u32,
    }

    impl Storage for Holds {
        fn list(&mut self) -> Result<Option<String>, String> {
            if self.silent {
                return Err("connection refused".to_owned());
            }
            self.lists += 1;
            let mut all = String::new();
            let mut add = |key: &str, size: usize| {
                let one = serde_json::json!({
                    "status": "success", "type": "file", "key": key, "size": size
                });
                all.push_str(&format!("{one}\n"));
            };
            for (key, bytes) in &self.files {
                add(key, bytes.len() + self.listed_longer);
            }
            if self.grows && self.lists > 1 {
                add("data/new", 1);
            }
            all.push_str("{\"status\":\"end\"}\n");
            Ok(Some(all))
        }

        fn send(&mut self, names: Vec<u8>, take: Take) -> Result<(), String> {
            let mut all: Vec<u8> = Vec::new();
            for name in String::from_utf8(names).unwrap().lines() {
                let (_, bytes) = self.files.iter().find(|(key, _)| *key == name).unwrap();
                all.extend(format!("object {name}\n").bytes());
                all.extend(*bytes);
                all.extend(format!("\nsaved {name}\n").bytes());
            }
            all.extend(b"end\n");
            all.truncate(self.cut.unwrap_or(all.len()));
            take(&mut all.as_slice())
        }
    }

    /// Whatever a key is, its file's name is one both systems take, and stays in its folder.
    #[test]
    fn a_files_name_is_safe_whatever_its_key_is() {
        let long = format!("learning/{}.png", "x".repeat(900));
        let keys = [
            "../x",
            "..",
            "a/../../etc/passwd",
            "C:\\Windows\\x",
            "con",
            "a/NUL.txt",
            "a/Frame",
            "a/frame",
            "a/trailing. ",
            "a/<>:\"|?*\r.exe",
            "录音/语音 🙂.webm",
            long.as_str(),
        ];
        let mut seen = BTreeSet::new();
        for (number, key) in keys.iter().enumerate() {
            let name = name(number + 1, key, kind(key, b""));
            assert!(name.len() < 64, "{key:?}: {name}");
            assert!(
                name.starts_with(|c: char| c.is_ascii_digit())
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
                    && name.matches('.').count() <= 1
                    && !name.ends_with('.'),
                "{key:?}: {name}"
            );
            assert!(seen.insert(name.to_ascii_lowercase()), "{key:?}: {name}");
        }
        let named = |key: &str, head: &[u8]| name(1, key, kind(key, head));
        assert_eq!(
            named(
                "learning/recordings/o/1/i/ab/frames/3",
                b"\x89PNG\r\n\x1a\n"
            ),
            "000001-frames-3.png"
        );
        assert_eq!(
            named("a/ab/narration", b"\0\0\0\x1cftypM4A "),
            "000001-ab-narration.m4a"
        );
        assert_eq!(named("a/ab/events", b"[{}]"), "000001-ab-events.json");
        assert_eq!(named("a/b/c.jsonl", b"{}\n{}"), "000001-b-c.jsonl");
        assert_eq!(named("a/b/run.exe", b"MZ"), "000001-b-run-exe");
    }

    /// A list that says it failed, or stops before its end, is none; folder marks are no files.
    #[test]
    fn only_a_whole_list_counts() {
        let one = "{\n \"status\": \"success\",\n \"key\": \"data/a/b\",\n \"size\": 3\n}\n";
        let mark = "{\"status\":\"success\",\"type\":\"folder\",\"key\":\"data/a/\",\"size\":0}\n";
        let end = "{\"status\":\"end\"}\n";
        assert_eq!(
            listed(&format!("{one}{mark}{end}")).unwrap(),
            BTreeMap::from([("data/a/b".to_owned(), 3)])
        );
        assert_eq!(listed(end).unwrap(), BTreeMap::new());
        for broken in [
            String::new(),
            one.to_owned(),
            format!("{one}{{\"status\":\"error\",\"error\":{{}}}}\n{end}"),
            format!("{one}{{\"status\":\"succ"),
            format!("{{\"status\":\"success\",\"key\":\"data/a\\nb\",\"size\":1}}\n{end}"),
        ] {
            assert!(listed(&broken).is_err(), "{broken}");
        }
    }

    /**
    The scripts themselves, in a real shell, with `mc` stood in for by one that reads a folder: every
    file arrives byte for byte, the table names where each came from, transcripts stay out, the login
    is on no command line, and a file the storage can't give ends the copy.
    */
    #[cfg(unix)]
    #[test]
    fn what_a_shell_sends_is_what_is_saved() {
        struct Shell(std::path::PathBuf);

        impl Shell {
            fn script(&self, script: &str) -> Command {
                const MC: &str = r#"mc() {
  printf '%s\n' "$*" >>"$LAB/asked"
  shift 2
  case "$1" in
    alias) cat >"$LAB/signed-in" ;;
    ls) cat "$LAB/list" ;;
    cat) cat "$LAB/$2" ;;
  esac
}
"#;
                let mut command = Command::new("sh");
                command
                    .arg("-c")
                    .arg(format!("{MC}{SIGN_IN}{script}"))
                    .env("LAB", &self.0)
                    .env("MINIO_ROOT_USER", "someone")
                    .env("MINIO_ROOT_PASSWORD", "pass: $(word)");
                command
            }
        }

        impl Storage for Shell {
            fn list(&mut self) -> Result<Option<String>, String> {
                let output = self.script(LIST).output().unwrap();
                assert!(output.status.success(), "{output:?}");
                Ok(Some(String::from_utf8(output.stdout).unwrap()))
            }

            fn send(&mut self, names: Vec<u8>, take: Take) -> Result<(), String> {
                let minute = Duration::from_secs(60);
                crate::quiet::output_read_within(self.script(SEND), names, minute, minute, take)
            }
        }

        let lab = std::env::temp_dir().join(format!("scv1-files-{}", uuid::Uuid::new_v4()));
        let large: Vec<u8> = (0..3_000_000u32).map(|n| (n % 251) as u8).collect();
        let files: [(&str, &[u8]); 5] = [
            (
                "data/learning/r/frames/1",
                b"\xff\xd8\xff\0\n\nsaved x\nend\n",
            ),
            ("data/learning/r/it's \"a\" \\n $(x) ü", b""),
            ("data/learning/r/narration", &large),
            ("data/thread-transcripts/v1/o/t", b"moved"),
            ("other/run-1/events.jsonl", b"{}\n{}"),
        ];
        let mut list = String::new();
        for (key, bytes) in files {
            let file = lab.join("saved").join(key);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, bytes).unwrap();
            let one = serde_json::json!({"status": "success", "key": key, "size": bytes.len()});
            list.push_str(&format!("{one}\n"));
        }
        std::fs::write(lab.join("list"), &list).unwrap();

        let copy = lab.join("copy");
        private_folder(&copy).unwrap();
        let named = BTreeSet::from(["learning/r/narration", "learning/gone"].map(str::to_owned));
        let saved = save(&copy, &mut Shell(lab.clone()), &named).unwrap();
        assert_eq!((saved.files, saved.missing), (4, 1));
        let table = std::fs::read_to_string(copy.join(INDEX)).unwrap();
        let rows: Vec<&str> = table.lines().collect();
        assert_eq!(
            rows,
            [
                "file,bucket,name in the storage,bytes,content type",
                "files/000001-frames-1.jpg,\"data\",\"learning/r/frames/1\",18,image/jpeg",
                "files/000002-r-it-s--a---n---x---,\"data\",\
                 \"learning/r/it's \"\"a\"\" \\n $(x) ü\",0,",
                "files/000003-r-narration,\"data\",\"learning/r/narration\",3000000,",
                "files/000004-run-1-events.jsonl,\"other\",\"run-1/events.jsonl\",5,\
                 application/x-ndjson",
            ]
        );
        for (name, bytes) in [
            ("000001-frames-1.jpg", files[0].1),
            ("000002-r-it-s--a---n---x---", files[1].1),
            ("000003-r-narration", files[2].1),
            ("000004-run-1-events.jsonl", files[4].1),
        ] {
            let here = std::fs::read(copy.join(FOLDER).join(name)).unwrap();
            assert!(here == bytes, "{name} came different");
        }
        assert_eq!(std::fs::read_dir(copy.join(FOLDER)).unwrap().count(), 4);
        assert_eq!(
            std::fs::read_to_string(lab.join("signed-in")).unwrap(),
            "someone\npass: $(word)\n"
        );
        let asked = std::fs::read_to_string(lab.join("asked")).unwrap();
        assert!(!asked.contains("word"), "{asked}");

        // Listed, and gone when it is asked for.
        std::fs::remove_file(lab.join("saved/other/run-1/events.jsonl")).unwrap();
        let again = lab.join("again");
        private_folder(&again).unwrap();
        let failed = save(&again, &mut Shell(lab.clone()), &named);
        assert!(failed.is_err(), "{failed:?}");
        assert!(!again.join(INDEX).exists());
        let _ = std::fs::remove_dir_all(&lab);
    }
}
