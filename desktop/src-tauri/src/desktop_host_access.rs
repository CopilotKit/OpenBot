//! Owner approval is collected by native dialogs, never by an app/tool-provided answer.
use openbot_desktop_lib::host_access::{
    command_approval, ApprovedFolder, ChooseFolderPrompt, CommandAllowed, CommandApproval,
    CommandPolicy, CommandPrompt, HostAccessError, HostAccessResult, HostApprovalUi, LapsedAction,
    LapsedApproval, LocalCommandAllowList, WritePrompt,
};
use openbot_desktop_lib::paths;
use std::path::Path;
use tauri::Manager;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

const ALLOW_ONCE: &str = "Allow once";
const ALWAYS_HERE: &str = "Always allow in this folder";
const DENY: &str = "Deny";
/// What the server is told when the person presses Deny. It reaches the Bot, and the person reads it
/// on the Computer page and under the step in the conversation, so it names no "owner": the person
/// at this computer is the one reading it. The server knows this sentence (`DENIED_ON_DESKTOP` in
/// the server) and records it as the person declining; change both together.
const DECLINED: &str = "Declined in OpenBot Desktop.";

pub struct NativeApproval<R: tauri::Runtime>(pub tauri::AppHandle<R>);

fn refused(message: impl Into<String>) -> HostAccessError {
    HostAccessError::Denied(message.into())
}

/// The approved folder as a person reads it. The grant keeps it canonical, `\\?\C:\...` on Windows,
/// for its containment checks; the dialog shows it plain.
fn folder(root: &Path) -> String {
    paths::plain(root.to_path_buf()).display().to_string()
}

// A native message dialog is deliberately small. Refuse content that cannot be reviewed here;
// truncating it would authorize bytes the person never saw.
// Measured as sent and as shown: hidden characters are written out (`visible_keeping_lines`), so
// 2,000 of them would be about 16,000 on screen.
fn reviewable(value: &str) -> HostAccessResult<()> {
    let shown = visible_keeping_lines(value);
    if value.chars().count() > 2_000
        || shown.chars().count() > 2_000
        || shown.lines().count() > 24
        || value.contains('\0')
    {
        return Err(refused("This operation is too large for native approval. Ask the Bot for a smaller edit or command."));
    }
    Ok(())
}

/// The longest path a dialog shows, after `visible`, so the rest of the dialog stays in view. A
/// longer one is refused, not cut: the person approves only a path they saw whole.
const LONGEST_SHOWN_PATH: usize = 400;

/// A path as a dialog shows it: `visible`, and refused when too long to read whole.
fn shown_path(path: &str) -> HostAccessResult<String> {
    let shown = visible(path);
    if shown.chars().count() > LONGEST_SHOWN_PATH {
        return Err(refused(
            "This path is too long for native approval. Ask the Bot to use a shorter one.",
        ));
    }
    Ok(shown)
}

/// `text` with every character that is invisible or changes text direction written out instead:
/// control characters (`\n`, `\u{1b}`), text-direction marks, embeddings, overrides and isolates,
/// and characters that draw as nothing (zero-width, blank fillers, tags).
fn visible(text: &str) -> String {
    shown(text, false)
}

/// `visible`, keeping line breaks and tabs: for a command or a file's content, read whole.
fn visible_keeping_lines(text: &str) -> String {
    shown(text, true)
}

fn shown(text: &str, keep_lines: bool) -> String {
    text.chars()
        .map(|ch| match ch {
            '\n' | '\t' if keep_lines => ch.to_string(),
            '\n' => "\\n".to_owned(),
            '\r' => "\\r".to_owned(),
            '\t' => "\\t".to_owned(),
            ch if ch.is_control() || hides_or_reorders(ch) => {
                format!("\\u{{{:x}}}", u32::from(ch))
            }
            ch => ch.to_string(),
        })
        .collect()
}

/// The one list of characters that draw as nothing or change how the text around them reads. Every
/// dialog's text goes through it (`shown`).
fn hides_or_reorders(ch: char) -> bool {
    matches!(
        ch,
        '\u{00ad}'
            | '\u{034f}'
            | '\u{061c}'
            | '\u{115f}'
            | '\u{1160}'
            | '\u{17b4}'
            | '\u{17b5}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{2069}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e007f}'
    )
}

/// The Bot's name as the dialogs show it: chosen by whoever made the Bot, so `visible`.
fn bot_label(name: Option<&str>, id: &str) -> String {
    visible(name.unwrap_or(id)).chars().take(120).collect()
}

/// The "Allow folder access?" dialog's text.
///
/// It names nobody as the requester. This app always runs the personal edition (`env.rs`), where the
/// one person at this computer is the only one who can ask, so the line only ever named them to
/// themselves, and by the server's internal id (`dev-local-user`) at that. Access is revoked on
/// Settings → Computer, the page's name in that edition. The folder's name is shown as written
/// (`visible`), as in the other dialogs.
fn folder_access_message(bot: &str, root: &Path) -> String {
    let folder = visible(&folder(root));
    format!(
        "Bot: {bot}\n\nFolder: {folder}\n\nAllow this Bot to read this folder for this OpenBot session? Each edit and command asks separately. You can revoke access in Settings → Computer."
    )
}

/// The "Allow this file change?" dialog's text. The folder's name, the path and the content come
/// from the Bot, so they are shown as written, with their control characters and text-direction
/// characters made visible: each stays on one line, in order, and the content keeps only its own
/// lines and tabs.
fn write_message(
    bot: &str,
    root: &Path,
    relative_path: &str,
    content: &str,
) -> HostAccessResult<String> {
    Ok(format!(
        "Bot: {bot}\nFolder: {}\nFile: {}\n\nNew content:\n{}\n\nAllow this exact change once? OpenBot keeps the previous contents when replacing a file.",
        shown_path(&folder(root))?,
        shown_path(relative_path)?,
        visible_keeping_lines(content)
    ))
}

/// The "Allow this command?" dialog's text.
///
/// Every path is one on this computer. The command runs in a sandbox whose own paths
/// (`/approved`, `/workspace`) mean nothing to the person, so none is shown: the approved folder,
/// and the folder inside it the command runs in when that is not the approved folder itself.
fn command_message(
    bot: &str,
    root: &Path,
    working_directory: Option<&Path>,
    command: &str,
    access: &str,
    setting: &str,
) -> HostAccessResult<String> {
    let runs_in = match working_directory.filter(|directory| *directory != root) {
        Some(directory) => format!("\nRuns in: {}", shown_path(&folder(directory))?),
        None => String::new(),
    };
    // The folders' names and the command can come from the Bot: `visible`, as in `write_message`.
    Ok(format!(
        "Bot: {bot}\nFolder: {}{runs_in}\n\nCommand:\n{}\n\n{access}\nNetwork access is disabled.\n\n{setting}",
        shown_path(&folder(root))?,
        visible_keeping_lines(command)
    ))
}

/// The notice shown when the person allowed an action after OpenBot had stopped waiting for the
/// answer: its title and its text.
fn lapsed_notice(bot: &str, action: LapsedAction) -> (&'static str, String) {
    match action {
        LapsedAction::Command => (
            "This command didn't run",
            format!(
                "OpenBot stopped waiting for your answer, so {bot}'s command didn't run. Ask {bot} again to run it."
            ),
        ),
        LapsedAction::FileChange => (
            "This file wasn't changed",
            format!(
                "OpenBot stopped waiting for your answer, so {bot}'s change wasn't made. Ask {bot} again to make it."
            ),
        ),
    }
}

/// What the person pressed on the three-button command dialog. The plugin reports custom buttons by
/// their label; anything else, including a plain Yes or No, is a denial.
#[derive(Debug, PartialEq, Eq)]
enum CommandChoice {
    Once,
    Always,
    Deny,
}

fn command_choice(result: &MessageDialogResult) -> CommandChoice {
    match result {
        MessageDialogResult::Custom(label) if label == ALLOW_ONCE => CommandChoice::Once,
        MessageDialogResult::Custom(label) if label == ALWAYS_HERE => CommandChoice::Always,
        _ => CommandChoice::Deny,
    }
}

impl<R: tauri::Runtime> NativeApproval<R> {
    /// The desktop's own record of folders where the person stopped being asked about commands.
    fn allow_list(&self) -> HostAccessResult<LocalCommandAllowList> {
        let directory = self
            .0
            .path()
            .app_config_dir()
            .map_err(|error| refused(error.to_string()))?;
        Ok(LocalCommandAllowList::new(
            directory.join("host-command-approvals.json"),
        ))
    }

    fn window(&self) -> HostAccessResult<tauri::WebviewWindow<R>> {
        let window = self
            .0
            .get_webview_window("main")
            .ok_or_else(|| refused("The local OpenBot window is closed."))?;
        window.show().map_err(|error| refused(error.to_string()))?;
        crate::focus(&window, "a Bot asks to use this computer");
        Ok(window)
    }

    fn confirm(&self, title: &str, message: String) -> HostAccessResult<()> {
        let window = self
            .0
            .get_webview_window("main")
            .ok_or_else(|| refused("The local OpenBot window is closed."))?;
        window.show().map_err(|error| refused(error.to_string()))?;
        crate::focus(&window, "a Bot asks to use this computer");
        let allowed = self
            .0
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Allow once".into(),
                "Deny".into(),
            ))
            .parent(&window)
            .blocking_show();
        if allowed {
            Ok(())
        } else {
            Err(refused(DECLINED))
        }
    }
}

impl<R: tauri::Runtime> HostApprovalUi for NativeApproval<R> {
    fn choose_folder(&self, request: &ChooseFolderPrompt) -> HostAccessResult<ApprovedFolder> {
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        let window = self
            .0
            .get_webview_window("main")
            .ok_or_else(|| refused("The local OpenBot window is closed."))?;
        window.show().map_err(|error| refused(error.to_string()))?;
        crate::focus(&window, "a Bot asks to use this computer");
        let picked = self
            .0
            .dialog()
            .file()
            .set_title(format!("Choose a folder for {bot} to read"))
            .set_parent(&window)
            .blocking_pick_folder()
            .ok_or_else(|| refused("No folder was approved."))?;
        let picked = picked
            .into_path()
            .map_err(|error| refused(error.to_string()))?;
        // Resolved first, so the dialog names the folder that would be granted (the broker
        // refuses a path that does not resolve to itself).
        let root = std::fs::canonicalize(&picked)
            .map_err(|_| refused("That folder cannot be granted to a Bot."))?;
        self.confirm("Allow folder access?", folder_access_message(&bot, &root))?;
        Ok(ApprovedFolder { root })
    }

    fn confirm_write(&self, request: &WritePrompt) -> HostAccessResult<()> {
        reviewable(&request.content)?;
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        self.confirm(
            "Allow this file change?",
            write_message(
                &bot,
                &request.root,
                &request.relative_path,
                &request.content,
            )?,
        )
    }

    fn confirm_command(&self, request: &CommandPrompt) -> HostAccessResult<CommandAllowed> {
        reviewable(&request.command)?;
        let list = self.allow_list()?;
        let allowed_here = list.allows(&request.bot_id, &request.root);
        let offer_always =
            match command_approval(request.command_policy, allowed_here, request.writable) {
                CommandApproval::Refuse => {
                    return Err(refused("Commands on this computer are set to never run."))
                }
                CommandApproval::Proceed => return Ok(CommandAllowed::Once),
                CommandApproval::Ask { offer_always } => offer_always,
            };
        let bot = bot_label(request.bot_name.as_deref(), &request.bot_id);
        let access = if request.writable {
            "This command may edit or delete files in the approved folder. Commands cannot be undone automatically."
        } else {
            "The approved folder stays read-only. The command can write only to its temporary workspace."
        };
        let setting = if offer_always {
            format!(
                "Your OpenBot setting: {}. Choose \"{ALWAYS_HERE}\" to stop asking about {bot}'s read-only commands in this folder on this computer.",
                request.command_policy.label()
            )
        } else if request.writable && request.command_policy == CommandPolicy::Allow {
            format!(
                "Your OpenBot setting: {}. Commands that can edit files still ask every time.",
                request.command_policy.label()
            )
        } else {
            format!(
                "Your OpenBot setting: {}. Change it in Settings → Approvals.",
                request.command_policy.label()
            )
        };
        let message = command_message(
            &bot,
            &request.root,
            request.working_directory.as_deref(),
            &request.command,
            access,
            &setting,
        )?;
        if !offer_always {
            return self
                .confirm("Allow this command?", message)
                .map(|()| CommandAllowed::Once);
        }
        let window = self.window()?;
        let result = self
            .0
            .dialog()
            .message(message)
            .title("Allow this command?")
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                ALLOW_ONCE.into(),
                ALWAYS_HERE.into(),
                DENY.into(),
            ))
            .parent(&window)
            .blocking_show_with_result();
        // "Always allow" is saved by the broker once it has checked the folder is still granted
        // (`remember_always`), never here, so it is saved together with the grant.
        match command_choice(&result) {
            CommandChoice::Once => Ok(CommandAllowed::Once),
            CommandChoice::Always => Ok(CommandAllowed::AlwaysHere),
            CommandChoice::Deny => Err(refused(DECLINED)),
        }
    }

    fn remember_always(&self, bot_id: &str, root: &Path) -> HostAccessResult<()> {
        self.allow_list()?.remember(bot_id, root)
    }

    fn grant_revoked(&self, bot_id: &str, root: &Path) {
        let forgotten = self.allow_list().and_then(|list| list.forget(bot_id, root));
        if let Err(error) = forgotten {
            log::warn!(
                "[host access] could not forget \"{ALWAYS_HERE}\" for a revoked folder: {error}"
            );
        }
    }

    fn approval_lapsed(&self, notice: &LapsedApproval) {
        let bot = bot_label(notice.bot_name.as_deref(), &notice.bot_id);
        let (title, message) = lapsed_notice(&bot, notice.action);
        let mut dialog = self
            .0
            .dialog()
            .message(message)
            .title(title)
            .kind(MessageDialogKind::Info)
            .buttons(MessageDialogButtons::Ok);
        if let Some(window) = self.0.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        // Waited for, like any dialog here: the next one is shown when this one is closed, never
        // on top of it (`prompt_turn` in `host_access.rs`).
        dialog.blocking_show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn a_late_allow_says_nothing_ran_and_names_the_bot() {
        let (title, message) = lapsed_notice("Research Bot", LapsedAction::Command);
        assert_eq!(title, "This command didn't run");
        assert!(
            message.contains("Research Bot's command didn't run"),
            "{message}"
        );
        let (title, message) = lapsed_notice("Research Bot", LapsedAction::FileChange);
        assert_eq!(title, "This file wasn't changed");
        assert!(
            message.contains("Research Bot's change wasn't made"),
            "{message}"
        );
    }

    #[test]
    fn only_a_named_button_allows_a_command() {
        assert_eq!(
            command_choice(&MessageDialogResult::Custom(ALLOW_ONCE.into())),
            CommandChoice::Once
        );
        assert_eq!(
            command_choice(&MessageDialogResult::Custom(ALWAYS_HERE.into())),
            CommandChoice::Always
        );
        assert_eq!(
            command_choice(&MessageDialogResult::Custom(DENY.into())),
            CommandChoice::Deny
        );
        assert_eq!(
            command_choice(&MessageDialogResult::Cancel),
            CommandChoice::Deny
        );
        assert_eq!(
            command_choice(&MessageDialogResult::Custom("something else".into())),
            CommandChoice::Deny
        );
    }

    /// A grant's folder is canonical, which Windows answers as `\\?\C:\Users\...`. The approval
    /// dialogs name it as a person reads it.
    #[test]
    fn approval_names_the_folder_without_the_windows_extended_length_prefix() {
        let root =
            std::env::temp_dir().join(format!("openbot-approval-folder-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let granted = std::fs::canonicalize(&root).unwrap();
        let shown = folder(&granted);
        assert!(!shown.starts_with(r"\\?\"), "{shown}");
        assert_eq!(std::fs::canonicalize(&shown).unwrap(), granted);
        #[cfg(windows)]
        assert_eq!(
            folder(Path::new(r"\\?\C:\Users\Administrator\Projects")),
            r"C:\Users\Administrator\Projects"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Found on Windows: the dialog read "Requested by: dev-local-user", the server's internal id for
    /// the one person, and sent them to "Computers", a page the personal edition calls Computer.
    #[test]
    fn folder_access_names_no_internal_requester_and_the_page_as_it_is_called() {
        assert_eq!(
            folder_access_message("Personal Assistant", Path::new(r"C:\acc\share")),
            "Bot: Personal Assistant\n\nFolder: C:\\acc\\share\n\nAllow this Bot to read this folder for this OpenBot session? Each edit and command asks separately. You can revoke access in Settings → Computer."
        );
    }

    /// The folder access dialog shows the folder's name as written: a line break or a direction
    /// override in it is written out, so it stays on its one "Folder:" line, in order.
    #[test]
    fn the_folder_access_dialog_shows_the_folders_name_as_written() {
        let root = PathBuf::from(format!("/Users/me/{}", with_specials("share\nFolder: /")));
        let message = folder_access_message("Research Bot", &root);
        println!("{message:?}");
        let raw: Vec<String> = message
            .chars()
            .filter(|ch| SPECIAL_CHARACTERS.contains(ch))
            .map(|ch| format!("U+{:04X}", u32::from(ch)))
            .collect();
        assert!(raw.is_empty(), "shown raw: {raw:?}\n{message}");
        let folder_lines = message
            .lines()
            .filter(|line| line.starts_with("Folder:"))
            .count();
        assert_eq!(folder_lines, 1, "{message}");
    }

    /// Found on Windows: "Folder: C:\acc\share" above "Working folder: /workspace", a path inside the
    /// Bot's sandbox, and not even the one the command ran in (that is the approved folder).
    #[test]
    fn command_approval_shows_only_folders_on_this_computer() {
        let root =
            std::env::temp_dir().join(format!("openbot-command-folder-{}", std::process::id()));
        let inner = root.join("reports");
        std::fs::create_dir_all(&inner).unwrap();
        let access = "The approved folder stays read-only. The command can write only to its temporary workspace.";
        let setting = "Your OpenBot setting: ask every time. Change it in Settings → Approvals.";

        let message = |working_directory: Option<&Path>| {
            command_message(
                "Personal Assistant",
                &root,
                working_directory,
                "dir",
                access,
                setting,
            )
            .unwrap()
        };
        assert_eq!(
            message(None),
            format!(
                "Bot: Personal Assistant\nFolder: {}\n\nCommand:\ndir\n\n{access}\nNetwork access is disabled.\n\n{setting}",
                folder(&root)
            )
        );
        // Asked to run in the approved folder itself, which is where it runs anyway.
        assert_eq!(message(Some(&root)), message(None));
        let in_reports = message(Some(&inner));
        assert!(
            in_reports.starts_with(&format!(
                "Bot: Personal Assistant\nFolder: {}\nRuns in: {}\n\nCommand:\ndir\n\n",
                folder(&root),
                folder(&inner)
            )),
            "{in_reports}"
        );
        for message in [message(None), in_reports] {
            assert!(!message.contains("/workspace"), "{message}");
            assert!(!message.contains("/approved"), "{message}");
            assert!(!message.contains("Working folder"), "{message}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Pressing Deny answered "The local owner denied this operation.", which the person read on the
    /// Computer page and under the step: about themselves, as somebody else.
    #[test]
    fn a_denial_says_where_it_was_declined_and_names_no_owner() {
        assert_eq!(DECLINED, "Declined in OpenBot Desktop.");
        assert!(!DECLINED.to_lowercase().contains("owner"));
    }

    /// Control, text-direction and invisible characters, as they can appear in a Bot's name, a
    /// folder's name, a command or a file's content.
    const SPECIAL_CHARACTERS: [char; 17] = [
        '\r',
        '\u{1b}',
        '\u{00ad}',
        '\u{061c}',
        '\u{115f}',
        '\u{1160}',
        '\u{180e}',
        '\u{200b}',
        '\u{200f}',
        '\u{2028}',
        '\u{202e}',
        '\u{2066}',
        '\u{2800}',
        '\u{3164}',
        '\u{feff}',
        '\u{e0041}',
        '\u{e007f}',
    ];

    fn with_specials(text: &str) -> String {
        let mut marked = text.to_owned();
        for ch in SPECIAL_CHARACTERS {
            marked.push(ch);
            marked.push('x');
        }
        marked
    }

    /// The dialogs show the Bot's text as written: a direction override, a carriage return, a
    /// zero-width character or a line break ("Folder: /") is written out, and the command and the
    /// content keep their own lines and tabs.
    #[test]
    fn a_bots_text_shows_in_the_approval_dialogs_as_it_is() {
        let root = PathBuf::from(format!("/Users/me/{}", with_specials("share\nFolder: /")));
        let runs_in = root.join(with_specials("reports\nRuns in: /"));
        let bot = bot_label(Some(&with_specials("Research\nBot: Other")), "bot-a");
        let command = format!("ls -la\n\techo {}", with_specials("done"));
        let content = format!("line one\n\tline two {}", with_specials("end"));
        let access = "The approved folder stays read-only.";
        let setting = "Your OpenBot setting: ask every time.";

        let command_dialog =
            command_message(&bot, &root, Some(&runs_in), &command, access, setting).unwrap();
        let write_dialog = write_message(
            &bot,
            &root,
            &with_specials("notes.txt\nFile: other.txt"),
            &content,
        )
        .unwrap();
        for message in [&command_dialog, &write_dialog] {
            let raw: Vec<String> = message
                .chars()
                .filter(|ch| SPECIAL_CHARACTERS.contains(ch))
                .map(|ch| format!("U+{:04X}", u32::from(ch)))
                .collect();
            assert!(raw.is_empty(), "shown raw: {raw:?}\n{message}");
            for label in ["Bot:", "Folder:", "Runs in:", "File:"] {
                let lines = message
                    .lines()
                    .filter(|line| line.starts_with(label))
                    .count();
                assert!(lines <= 1, "{lines} lines start with {label:?}:\n{message}");
            }
        }
        assert!(
            command_dialog.contains("Command:\nls -la\n\techo done"),
            "{command_dialog}"
        );
        assert!(
            write_dialog.contains("New content:\nline one\n\tline two end"),
            "{write_dialog}"
        );
    }

    /// A path too long to read whole is refused, not cut, so the rest of the dialog stays in view
    /// and the person approves only a path they saw whole.
    #[test]
    fn a_path_too_long_to_read_whole_is_refused() {
        let root = PathBuf::from("/Users/me/share");
        let deep = root.join("a".repeat(500));
        assert!(command_message("Bot", &root, Some(&deep), "ls", "access", "setting").is_err());
        assert!(command_message("Bot", &deep, None, "ls", "access", "setting").is_err());
        assert!(write_message("Bot", &root, &"a".repeat(500), "content").is_err());
        assert!(command_message(
            "Bot",
            &root,
            Some(&root.join("a")),
            "ls",
            "access",
            "setting"
        )
        .is_ok());
    }

    /// More characters draw as nothing or change how text reads (a combining grapheme joiner,
    /// Khmer inherent vowels, a halfwidth filler, interlinear annotation marks, musical formatting
    /// marks): each is written out. And a command made of invisible characters is measured as the
    /// dialog shows it: 2,000 of them are about 16,000 once written out, over the limit, so it is
    /// refused as too large.
    #[test]
    fn more_hidden_characters_are_written_out_and_measured_as_shown() {
        let mut wrong = Vec::new();
        for ch in [
            '\u{034f}',
            '\u{17b4}',
            '\u{17b5}',
            '\u{ffa0}',
            '\u{fff9}',
            '\u{fffa}',
            '\u{fffb}',
            '\u{1d173}',
            '\u{1d177}',
            '\u{1d17a}',
        ] {
            if visible_keeping_lines(&format!("ls{ch}x")).contains(ch) {
                wrong.push(format!("U+{:04X} shown raw", u32::from(ch)));
            }
        }
        let hidden = "\u{200b}".repeat(2_000);
        if reviewable(&hidden).is_ok() {
            wrong.push(format!(
                "2,000 hidden characters, {} once shown, were let through",
                visible_keeping_lines(&hidden).chars().count()
            ));
        }
        assert!(reviewable(&"x".repeat(2_000)).is_ok());
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    #[test]
    fn approval_never_silently_truncates_requested_changes() {
        assert!(reviewable("hello\nworld").is_ok());
        assert!(reviewable(&"x".repeat(2_001)).is_err());
        assert!(reviewable(&"x\n".repeat(25)).is_err());
        assert!(reviewable("hello\0hidden").is_err());
    }
}
