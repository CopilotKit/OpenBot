//! The files this OpenBot leaves out for their size, kept on this computer
//! (`Here::set_aside`, `scv1_set_aside`), and what they let the move remove.

use super::*;
use crate::scv1_computer_files::{self, LeftFile};
use crate::scv1_set_aside::{self, Kept, Source};

const TOO_LARGE: &str = "a file on a Bot's computer is over 100 MB";

/// The note this OpenBot gives for files it left out for their size (the server's
/// `item-skipped`), with the other reasons it gave.
fn left_for_size(count: u64, items: &[&str], also: Option<&str>) -> Note {
    let reasons = match also {
        Some(other) => format!("{other}; {TOO_LARGE}"),
        None => TOO_LARGE.to_owned(),
    };
    Note {
        code: "item-skipped".into(),
        message: format!("{count} files couldn't be imported: {reasons}."),
        kind: Some("files".into()),
        count: Some(count),
        items: items.iter().map(|item| (*item).to_owned()).collect(),
        act_before_removal: None,
        records: None,
    }
}

fn kept(paths: &[&str]) -> Vec<SetAside> {
    paths
        .iter()
        .map(|path| SetAside {
            kind: "files".into(),
            path: (*path).into(),
        })
        .collect()
}

fn files_short(short: u64, notes: Vec<Note>) -> (Vec<Count>, Verification) {
    let exported = vec![
        count("conversations", 0),
        count("messages", 0),
        count("files", short + 1),
        count("settings", 0),
        count(crate::scv1_profiles::KIND, 0),
    ]
    .into_iter()
    .chain(nothing_else())
    .collect();
    let verified = Verification {
        notes,
        ..verification(true, &[("files", short + 1, 1, short)])
    };
    (exported, verified)
}

/// What was kept aside counts only when it is exactly what was left out for its size: the one note
/// of that kind gives that reason alone, its count is the shortfall, it names every file, and each
/// is a copy checked whole. One more or one fewer, or any other reason, keeps the earlier OpenBot.
#[test]
fn what_was_kept_aside_counts_only_when_it_is_exactly_what_was_left_for_size() {
    let accounted = |short: u64, notes: Vec<Note>, aside: &[SetAside]| {
        let (exported, verified) = files_short(short, notes);
        not_all_here(&exported, &verified, SAME_COMPUTER_ARRIVES, aside).is_none()
    };
    let two = || vec![left_for_size(2, &["a.iso", "b.iso"], None)];
    assert!(accounted(2, two(), &kept(&["b.iso", "a.iso"])));
    assert!(!accounted(2, two(), &[]), "nothing kept");
    assert!(!accounted(2, two(), &kept(&["a.iso"])), "one fewer");
    assert!(
        !accounted(2, two(), &kept(&["a.iso", "b.iso", "c.iso"])),
        "one more"
    );
    assert!(
        !accounted(2, two(), &kept(&["a.iso", "x.iso"])),
        "another file"
    );
    assert!(
        !accounted(3, two(), &kept(&["a.iso", "b.iso"])),
        "short by more than was left for size"
    );
    assert!(
        !accounted(
            2,
            vec![left_for_size(
                2,
                &["a.iso", "b.iso"],
                Some("its Bot didn't come")
            )],
            &kept(&["a.iso", "b.iso"])
        ),
        "another reason too"
    );
    assert!(
        !accounted(
            2,
            vec![
                left_for_size(2, &["a.iso", "b.iso"], None),
                Note {
                    code: "business-plan-feature-left-out".into(),
                    message: "2 files weren't imported.".into(),
                    kind: Some("files".into()),
                    count: Some(2),
                    items: Vec::new(),
                    act_before_removal: None,
                    records: None,
                },
            ],
            &kept(&["a.iso", "b.iso"])
        ),
        "another note of that kind"
    );
    let mut eleven = left_for_size(11, &["a.iso"; 10], None);
    eleven.count = Some(11);
    assert!(
        !accounted(11, vec![eleven], &kept(&["a.iso"; 11])),
        "more than the note names"
    );
}

/// This computer's side of the move, as `Scv1Here` does it, on a real shared computer: the files
/// left out for their size kept from it (`set_aside`), then every file on it compared with what
/// went and what was kept, and what was kept compared again (`stays`).
struct EarlierOnEngine {
    root: PathBuf,
    computer: Option<crate::stack::StoppedComputer>,
    left: Vec<LeftFile>,
    parent: PathBuf,
    free: Option<u64>,
    /// The copy cut short: the reading container killed as soon as it runs.
    cut: bool,
    /// The move as it was before: nothing kept aside.
    before: bool,
    kept: Vec<Kept>,
    carried: Vec<(String, String)>,
    removed: bool,
    /// The result's lines for the file links on its computer (`left_out`).
    links_said: Vec<String>,
}

impl EarlierOnEngine {
    fn computer(&mut self) -> &mut crate::stack::StoppedComputer {
        if self.computer.is_none() {
            let engine = crate::engine::Address::new(crate::engine::Engine::Docker, None)
                .pin()
                .unwrap();
            self.computer =
                Some(crate::stack::stopped_shared_computer(&engine, &self.root).unwrap());
        }
        self.computer.as_mut().unwrap()
    }
}

/// A copy that the engine cuts: the reading container killed as soon as it is seen running.
struct Cut<'a>(&'a mut crate::stack::StoppedComputer);

impl Source for Cut<'_> {
    fn digest(&mut self, candidates: &[String]) -> Result<Option<(String, u64, String)>, String> {
        self.0.digest(candidates)
    }
    fn copy(&mut self, at: &str, into: std::fs::File) -> Result<(), String> {
        let killer = std::thread::spawn(|| {
            for _ in 0..600 {
                let listed = std::process::Command::new("docker")
                    .args(["ps", "-q", "--filter", "label=openbot.move=set-aside"])
                    .output()
                    .unwrap();
                let ids = String::from_utf8_lossy(&listed.stdout).trim().to_owned();
                if !ids.is_empty() {
                    for id in ids.split_whitespace() {
                        let _ = std::process::Command::new("docker")
                            .args(["kill", id])
                            .output();
                    }
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            false
        });
        let copied = self.0.copy(at, into);
        assert!(killer.join().unwrap(), "the copy was never seen running");
        copied
    }
}

impl Here for EarlierOnEngine {
    fn left_out_counts(&mut self) -> Option<Vec<crate::move_waiting::LeftOut>> {
        Some(Vec::new())
    }
    fn skills_left_out(&mut self, _: &Verification) -> Option<crate::move_waiting::SkillsLeftOut> {
        Some(Default::default())
    }
    fn alone(&mut self) -> Result<bool, String> {
        Ok(true)
    }
    fn footprint(&mut self) -> Option<u64> {
        Some(1)
    }
    fn moved(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn remove(&mut self) -> Vec<String> {
        self.removed = true;
        Vec::new()
    }
    fn kept_until_arrived(&self) -> &'static [Arrives] {
        SAME_COMPUTER_ARRIVES
    }
    fn set_aside(&mut self) -> Result<KeptAside, String> {
        if self.before {
            return Ok(KeptAside::default());
        }
        let (left, parent, free, cut) =
            (self.left.clone(), self.parent.clone(), self.free, self.cut);
        let computer = self.computer();
        let separate = computer.separate().unwrap();
        assert!(separate, "each Bot's files in a folder of its own");
        let candidates =
            |file: &LeftFile| scv1_computer_files::left_at(file, separate, Some("user_1"));
        let names = |_: &str| "Research".to_owned();
        let kept = if cut {
            scv1_set_aside::set_aside(
                &mut Cut(computer),
                &left,
                &names,
                &candidates,
                &parent,
                free,
            )
        } else {
            scv1_set_aside::set_aside(computer, &left, &names, &candidates, &parent, free)
        }?;
        self.kept = kept;
        Ok(KeptAside {
            files: self
                .kept
                .iter()
                .map(|file| SetAside {
                    kind: "files".into(),
                    path: file.path.clone(),
                })
                .collect(),
            said: (!self.kept.is_empty()).then(|| "kept on this computer".to_owned()),
        })
    }
    fn stays(&mut self, _verification: &Verification) -> Option<String> {
        let kept = self.kept.clone();
        let mut carried = scv1_computer_files::Carried {
            person: Some("user_1".into()),
            ..Default::default()
        };
        carried.workspace.extend(self.carried.iter().cloned());
        carried.workspace.extend(
            kept.iter()
                .map(|file| (file.bot.clone(), file.path.clone())),
        );
        let computer = self.computer();
        let listing = computer.listing().unwrap();
        let left = scv1_computer_files::outside(&listing, true, &carried);
        if left.any() {
            return Some(format!("on its computer and not moved: {left:?}"));
        }
        let links = match computer
            .links()
            .and_then(|links| scv1_computer_files::links(&links, true, Some("user_1")))
        {
            Ok(links) => links,
            Err(detail) => return Some(format!("its file links couldn't be listed: {detail}")),
        };
        if !scv1_set_aside::unchanged(computer, &kept).unwrap() {
            return Some("a kept file changed".into());
        }
        self.links_said = scv1_computer_files::links_said(&links, &|_| "Research".to_owned());
        None
    }
    fn left_out(&mut self) -> Vec<String> {
        std::mem::take(&mut self.links_said)
    }
}

/// The SHA-256 of a file here.
fn sha256_of(path: &Path) -> String {
    use sha2::Digest as _;
    let mut hasher = sha2::Sha256::new();
    std::io::copy(&mut std::fs::File::open(path).unwrap(), &mut hasher).unwrap();
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/**
On a real engine: an earlier OpenBot's shared computer (its Compose `agent-computer` with its two
volumes, each Bot's files in a folder of its own) holding a 150 MB file the export left out for its
size, a file that went, and file links. The move keeps the big file on this computer, byte for byte,
and the earlier OpenBot is removed. As the move was before (`OPENBOT_TEST_BEFORE=1`), it stays. A
copy cut short counts for nothing and it stays; a disk without room copies nothing, says so, and it
stays. File links don't keep it: one line names them for the Bot, apart by where they point. A link
whose name can't be read keeps it; so does a file a link points to that didn't go. A link left out
for its size is never followed or copied, and it stays.

```sh
cargo test --locked --lib kept_whole -- --ignored
```
*/
#[test]
#[ignore = "creates an isolated Compose project and volumes on the selected engine"]
fn a_big_file_on_a_real_shared_computer_is_kept_whole_and_the_earlier_openbot_goes() {
    const IMAGE: &str = "ubuntu:24.04";
    let unique = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let project = format!("openbot-set-aside-{unique}");
    let base = std::env::temp_dir().join(format!("openbot-set-aside-real-{unique}"));
    let root = base.join("earlier");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        root.join(crate::stack::PROJECT_FILE),
        serde_json::json!({ "project": project }).to_string(),
    )
    .unwrap();
    std::fs::write(
        root.join("docker-compose.yml"),
        format!(
            "services:\n  agent-computer:\n    image: {IMAGE}\n    command: [\"sleep\", \"infinity\"]\n    environment:\n      COMPUTER_SEPARATE_WORKSPACES: \"on\"\n      COMPUTER_TOKEN: not-printed\n    volumes:\n      - agent-workspace:/workspace\n      - agent-profiles:/profiles\nvolumes:\n  agent-workspace: {{}}\n  agent-profiles: {{}}\n"
        ),
    )
    .unwrap();
    let compose = |args: &[&str]| {
        let output = std::process::Command::new("docker")
            .current_dir(&root)
            .env("COMPOSE_PROJECT_NAME", &project)
            .arg("compose")
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    };
    let seat = "/workspace/computers/user_1~agent_1";
    let workflow = std::panic::catch_unwind(|| {
        compose(&["up", "-d", "agent-computer"]);
        // The engine gives a volume's creation to the second, and a volume made within the second
        // the computer is found in isn't taken for its own (`StoppedComputer`): the move finds it
        // minutes after its volumes were made, here a second later.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        // 150 MB, sparse, with bytes of its own at each end.
        compose(&[
            "exec",
            "-T",
            "agent-computer",
            "sh",
            "-c",
            &format!(
                "set -e
                 mkdir -p {seat}/media {seat}/notes
                 truncate -s 150M {seat}/media/big.iso
                 printf start | dd of={seat}/media/big.iso conv=notrunc status=none
                 printf end | dd of={seat}/media/big.iso bs=1 seek=157286397 conv=notrunc status=none
                 echo plan > {seat}/notes/plan.md"
            ),
        ]);
        let source_sha = compose(&[
            "exec",
            "-T",
            "agent-computer",
            "sh",
            "-c",
            &format!("sha256sum < {seat}/media/big.iso"),
        ]);
        let source_sha = source_sha.split_whitespace().next().unwrap().to_owned();
        let big = LeftFile {
            bot: "agent_1".into(),
            path: "media/big.iso".into(),
            bytes: 150 * 1024 * 1024,
        };
        let link = LeftFile {
            bot: "agent_1".into(),
            path: "media/link.iso".into(),
            bytes: 150 * 1024 * 1024,
        };
        let run_case =
            |label: &str, left: Vec<LeftFile>, items: &[&str], free: Option<u64>, cut: bool| {
                let parent = base.join(label);
                std::fs::create_dir_all(&parent).unwrap();
                let mut local = MemoryLocal::new(bundle(&[100]));
                local.counts = vec![
                    count("conversations", 0),
                    count("messages", 0),
                    count("files", 2),
                    count("settings", 0),
                    count(crate::scv1_profiles::KIND, 0),
                ]
                .into_iter()
                .chain(nothing_else())
                .collect();
                let mut cloud = MemoryCloud {
                    verification: Some(Verification {
                        notes: vec![left_for_size(1, items, None)],
                        ..verification(true, &[("files", 2, 1, 1)])
                    }),
                    ..MemoryCloud::default()
                };
                let mut here = EarlierOnEngine {
                    root: root.clone(),
                    computer: None,
                    left,
                    parent: parent.clone(),
                    free,
                    cut,
                    before: std::env::var("OPENBOT_TEST_BEFORE").is_ok_and(|before| before == "1"),
                    kept: Vec::new(),
                    carried: vec![("agent_1".into(), "notes/plan.md".into())],
                    removed: false,
                    links_said: Vec::new(),
                };
                let moved = run(
                    &mut local,
                    &mut cloud,
                    &mut here,
                    &asked(),
                    &mut Steps::default(),
                );
                (moved, here, parent)
            };

        // The big file, kept whole: the earlier OpenBot goes.
        let (moved, here, parent) = run_case(
            "whole",
            vec![big.clone()],
            &["media/big.iso"],
            Some(u64::MAX),
            false,
        );
        eprintln!("whole: {moved:?}, removed: {}", here.removed);
        let saved = parent
            .join(scv1_set_aside::FOLDER)
            .join("Research/media/big.iso");
        assert!(
            here.removed,
            "kept whole, the earlier OpenBot goes: {moved:?}"
        );
        let moved = moved.unwrap();
        assert!(moved
            .notes
            .iter()
            .any(|note| note == "kept on this computer"));
        assert!(!moved.notes.iter().any(|note| note.contains(TOO_LARGE)));
        assert_eq!(sha256_of(&saved), source_sha);
        assert_eq!(std::fs::metadata(&saved).unwrap().len(), 150 * 1024 * 1024);
        eprintln!("whole: {} is {source_sha}", saved.display());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&saved), 0o600);
            assert_eq!(mode(&parent.join(scv1_set_aside::FOLDER)), 0o700);
            assert_eq!(
                mode(&parent.join(scv1_set_aside::FOLDER).join("Research")),
                0o700
            );
        }
        #[cfg(target_os = "macos")]
        {
            let marked = std::process::Command::new("xattr")
                .args(["-p", "com.apple.quarantine"])
                .arg(&saved)
                .output()
                .unwrap();
            assert!(marked.status.success(), "marked as downloaded");
            eprintln!(
                "whole: quarantine {}",
                String::from_utf8_lossy(&marked.stdout).trim()
            );
        }

        // Cut short: nothing counts, it stays, and no part is left.
        let (moved, here, parent) = run_case(
            "cut",
            vec![big.clone()],
            &["media/big.iso"],
            Some(u64::MAX),
            true,
        );
        eprintln!("cut: {moved:?}, removed: {}", here.removed);
        assert!(!here.removed);
        assert!(matches!(moved, Err(Failure::Mismatch { .. })));
        let research = parent.join(scv1_set_aside::FOLDER).join("Research/media");
        let left_there: Vec<_> = std::fs::read_dir(&research)
            .map(|entries| entries.map(|entry| entry.unwrap().file_name()).collect())
            .unwrap_or_default();
        assert!(left_there.is_empty(), "{left_there:?}");

        // No room: nothing copied, it says so, and it stays.
        let (moved, here, parent) = run_case(
            "full",
            vec![big.clone()],
            &["media/big.iso"],
            Some(1024),
            false,
        );
        eprintln!("full: {moved:?}, removed: {}", here.removed);
        assert!(!here.removed);
        match moved {
            Err(Failure::Mismatch { detail, .. }) => {
                assert!(detail.contains(scv1_set_aside::NO_ROOM), "{detail}")
            }
            other => panic!("{other:?}"),
        }
        assert!(!parent.join(scv1_set_aside::FOLDER).exists());

        // What went wrong below, said together at the end.
        let mut wrong: Vec<String> = Vec::new();
        // Each case stops the computer to read it: started again to change its files.
        let on_computer = |script: &str| {
            compose(&["start", "agent-computer"]);
            compose(&["exec", "-T", "agent-computer", "sh", "-c", script]);
        };

        // Links in a Bot's files: one into its folder, one out of it. They aren't carried, and
        // don't keep the earlier OpenBot; one line names them, for the Bot. The file the link
        // into the folder points to went.
        on_computer(&format!(
            "set -e
             ln -s ../notes/plan.md {seat}/media/plan-link.md
             ln -s /etc/passwd {seat}/media/link.iso"
        ));
        let (moved, here, _) = run_case(
            "links",
            vec![big.clone()],
            &["media/big.iso"],
            Some(u64::MAX),
            false,
        );
        eprintln!("links: {moved:?}, removed: {}", here.removed);
        if !here.removed {
            wrong.push(format!("links: the earlier OpenBot stayed: {moved:?}"));
        }
        let said = "2 file links in Research's files stay behind; the files they point to inside \
                    its folder are moved; 1 point outside its folder.";
        if !moved
            .as_ref()
            .is_ok_and(|moved| moved.notes.iter().any(|note| note == said))
        {
            wrong.push(format!("links: not named as left out: {moved:?}"));
        }

        // A link whose name can't be read: what it is isn't known, so the earlier OpenBot stays.
        on_computer(&format!(
            "ln -s ../notes/plan.md \"{seat}/media/two
lines.md\""
        ));
        let (moved, here, _) = run_case(
            "unread",
            vec![big.clone()],
            &["media/big.iso"],
            Some(u64::MAX),
            false,
        );
        eprintln!("unread: {moved:?}, removed: {}", here.removed);
        if here.removed {
            wrong.push(format!("unread: the earlier OpenBot went: {moved:?}"));
        }
        on_computer(&format!("rm \"{seat}/media/two\nlines.md\""));

        // A link into the folder whose file didn't go: that file keeps the earlier OpenBot.
        on_computer(&format!(
            "set -e
             echo draft > {seat}/notes/draft.md
             ln -s ../notes/draft.md {seat}/media/draft-link.md"
        ));
        let (moved, here, _) = run_case(
            "target",
            vec![big.clone()],
            &["media/big.iso"],
            Some(u64::MAX),
            false,
        );
        eprintln!("target: {moved:?}, removed: {}", here.removed);
        if here.removed {
            wrong.push(format!("target: the earlier OpenBot went: {moved:?}"));
        }
        on_computer(&format!(
            "rm {seat}/notes/draft.md {seat}/media/draft-link.md"
        ));
        assert!(wrong.is_empty(), "{wrong:#?}");

        // A link: never followed or copied, and it stays.
        let (moved, here, parent) = run_case(
            "link",
            vec![link],
            &["media/link.iso"],
            Some(u64::MAX),
            false,
        );
        eprintln!("link: {moved:?}, removed: {}", here.removed);
        assert!(!here.removed);
        assert!(matches!(moved, Err(Failure::Mismatch { .. })));
        assert!(!parent
            .join(scv1_set_aside::FOLDER)
            .join("Research/media/link.iso")
            .exists());
    });
    let _ = std::process::Command::new("docker")
        .current_dir(&root)
        .env("COMPOSE_PROJECT_NAME", &project)
        .args(["compose", "down", "--volumes", "--remove-orphans"])
        .output();
    let _ = std::fs::remove_dir_all(&base);
    if let Err(panic) = workflow {
        std::panic::resume_unwind(panic);
    }
}
