/*!
What a move from native Self-Contained to OpenBot Cloud leaves on this computer: the settings native
took from the earlier install's own database (`SPECS`: approval rules, network limits, the Chief of
Staff, connected accounts, saved logins, keys and the rest), which OpenBot Cloud doesn't take.

THE EXPORT SAYS IT. Every export to OpenBot Cloud declares each of `SPECS`, in its order, with how
many of the person's rows this OpenBot holds in it (`Manifest.leftBehind`, `WithLeftBehind`):
- `rows: 0`: counted, none;
- `rows: null`: may hold rows, not counted for this person.

An export whose server declared it already keeps that declaration. One that can't be counted
declares nothing.

WHOSE ROWS (`count`). An export is one person's, so it counts nothing of another member's:
- a table whose rows each name their person (`Spec::owner`, NOT NULL): the person's own rows;
- one where that column may be empty (a rule for everybody): the person's and the empty ones, for an
  admin; `null` for anyone else;
- one with no such column (the organization's own rows): counted for an admin, `null` for anyone
  else.

Only rows in the person's organization where the table has one, and only those the list's `person`
condition holds for (`scv1_tables`). Counts only: no row is read.

NOTHING GOES UNTIL THE PERSON CONFIRMS. What stays is named before the move starts (the preview,
`items`) and again before anything is removed (`stays`): a note that asks the person to act first,
so the removal waits for their confirmation, whatever OpenBot Cloud says of it. An export that
declared nothing is named the same way.
*/

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::move_to_cloud::{Estimate, Export, Local, MoveNote, Part};
use crate::scv1_tables::{columns_of, literal, tables};

/// The `hold` OpenBot Cloud's `createImport` answers when it holds what the move brings until the
/// person confirms. Without it the move to OpenBot Cloud stops before anything is packed.
pub const HELD: &str = "held";

/// One table of what native keeps that OpenBot Cloud doesn't take.
#[derive(Clone, Copy, Debug)]
pub struct Spec {
    pub table: &'static str,
    /// The column that names whose row it is, where it has one.
    pub owner: Option<&'static str>,
    /// Its rows belong to an organization (`organization_id`).
    pub organization: bool,
}

const fn spec(table: &'static str, owner: Option<&'static str>, organization: bool) -> Spec {
    Spec {
        table,
        owner,
        organization,
    }
}

const OWNER: Option<&str> = Some("owner_user_id");
const USER: Option<&str> = Some("user_id");
const NONE: Option<&str> = None;

/// Every table, in the order an export declares them.
pub const SPECS: &[Spec] = &[
    spec("approval_rules", OWNER, true),
    spec("approval_tool_permissions", OWNER, true),
    spec("bot_switch_offs", Some("switched_off_by"), true),
    spec("chiefs_of_staff", OWNER, true),
    spec("chief_of_staff_instructions", OWNER, true),
    spec("chief_of_staff_coverage", OWNER, true),
    spec("chief_of_staff_apps", OWNER, true),
    spec("components", NONE, true),
    spec("component_functions", NONE, true),
    spec("component_exclusions", NONE, true),
    spec("enterprise_settings", NONE, true),
    spec("capability_settings", NONE, true),
    spec("network_policies", NONE, true),
    spec("approval_team_settings", NONE, true),
    spec("approval_team_tool_permissions", NONE, true),
    spec("approval_team_connector_policies", NONE, true),
    spec("approval_bot_skips", OWNER, true),
    spec("approval_conversation_skips", OWNER, true),
    spec("default_opt_outs", OWNER, true),
    spec("morning_brief_settings", OWNER, true),
    spec("update_routing_preferences", OWNER, true),
    spec("action_policy", NONE, true),
    spec("proactive_notes", OWNER, true),
    spec("memory_sources", OWNER, true),
    spec("import_reminders", USER, true),
    spec("bug_reports", Some("reporter_user_id"), true),
    spec("bug_report_attachments", NONE, true),
    spec("voice_sessions", USER, true),
    spec("delivery_bindings", OWNER, true),
    spec("learning_person_spaces", USER, true),
    spec("learning_thread_bindings", USER, true),
    spec("learning_open_skills", USER, true),
    spec("learning_skill_approvals", USER, true),
    spec("bot_learned_changes", OWNER, true),
    spec("artifact_comment_threads", Some("created_by"), true),
    spec("artifact_comments", Some("author_id"), true),
    spec("artifact_grants", NONE, true),
    spec("artifact_page_permissions", Some("person_id"), true),
    spec("artifact_page_documents", NONE, true),
    spec("artifact_policies", NONE, true),
    spec("import_id_map", Some("person_id"), true),
    spec("group_messages", OWNER, true),
    spec("sandboxed_components", Some("authored_by"), true),
    spec("responsibility_source_bindings", OWNER, true),
    spec("responsibility_triggers", OWNER, true),
    spec("saved_logins", OWNER, true),
    spec("credentials", NONE, true),
    spec("additional_ai_connections", NONE, true),
    spec("ai_connections", NONE, true),
    spec("identity_links", USER, true),
    spec("push_devices", OWNER, false),
    spec("bot_browser_sign_ins", OWNER, true),
    spec("api_keys", Some("reference_id"), false),
];

/// One table as an export declares it: how many of the person's rows, or None when not counted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeftBehind {
    pub table: String,
    pub rows: Option<u64>,
}

/// `query` as the script native's database runs it: read only, with row-level policies off, so a
/// rule that would leave rows out makes it fail rather than count fewer
/// (`scv1_tables::people_settings`).
pub fn script(query: &str) -> String {
    let mut script = "begin transaction read only;\n".to_owned();
    for setting in crate::scv1_tables::people_settings() {
        script.push_str(setting);
        script.push_str(";\n");
    }
    script.push_str(query);
    script.push_str(";\ncommit;\n");
    script
}

/// The question of the person's membership (`me=<organization>=<role>`) and every column of
/// `SPECS`' tables (`column=<table>=<column>=<YES|NO nullable>`).
pub fn shape_query(person: &str) -> String {
    let names = SPECS
        .iter()
        .map(|spec| literal(spec.table))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "select 'me=' || coalesce(organization_id, '') || '=' || coalesce(role, '') from members \
         where user_id = {} union all select 'column=' || table_name || '=' || column_name || '=' \
         || is_nullable from information_schema.columns where table_schema = current_schema() \
         and table_name in ({names})",
        literal(person)
    )
}

/// A `shape_query` answer: the memberships, and each table's columns with whether each may be null.
struct Shape {
    me: Vec<(String, String)>,
    columns: BTreeMap<String, BTreeMap<String, bool>>,
}

fn shape(answer: &str) -> Result<Shape, String> {
    let mut found = Shape {
        me: Vec::new(),
        columns: BTreeMap::new(),
    };
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let fields: Vec<&str> = line.split('=').collect();
        match fields.as_slice() {
            ["me", organization, role] => found
                .me
                .push(((*organization).to_owned(), (*role).to_owned())),
            ["column", table, column, nullable] => {
                found
                    .columns
                    .entry((*table).to_owned())
                    .or_default()
                    .insert((*column).to_owned(), *nullable == "YES");
            }
            _ => {
                return Err(format!(
                    "its database answered a line of {} fields",
                    fields.len()
                ))
            }
        }
    }
    Ok(found)
}

/// How one table is declared: not counted, counted with nothing to ask (it isn't there), or asked
/// with this condition.
enum Plan {
    NotCounted,
    None,
    Asked(String),
}

fn plan(spec: &Spec, shape: &Shape, person: &str) -> Plan {
    // One membership: whose organization, and whether they are its admin.
    let [(organization, role)] = shape.me.as_slice() else {
        return Plan::NotCounted;
    };
    let admin = role == "admin";
    let Some(columns) = shape.columns.get(spec.table) else {
        return Plan::None;
    };
    let shared = match spec.owner {
        None => true,
        Some(owner) => match columns.get(owner) {
            Some(nullable) => *nullable,
            None => return Plan::NotCounted,
        },
    };
    if shared && !admin {
        return Plan::NotCounted;
    }
    let mut scope = Vec::new();
    if spec.organization {
        if organization.is_empty() || !columns.contains_key("organization_id") {
            return Plan::NotCounted;
        }
        scope.push(format!("organization_id = {}", literal(organization)));
    }
    if let Some(owner) = spec.owner {
        scope.push(if shared {
            format!(
                "({owner} = {person} or {owner} is null)",
                person = literal(person)
            )
        } else {
            format!("{owner} = {}", literal(person))
        });
    }
    if scope.is_empty() {
        return Plan::NotCounted;
    }
    // The list's condition for which rows a person made, where this database has its columns.
    if let Some(made) = tables()
        .get(spec.table)
        .and_then(|entry| entry.person.as_deref())
    {
        if columns_of(made)
            .iter()
            .all(|column| columns.contains_key(column))
        {
            scope.push(format!("({made})"));
        }
    }
    Plan::Asked(scope.join(" and "))
}

/// Each of `SPECS` with how many of `person`'s rows native's database holds, asked of it read only
/// (`ask` runs a `script`). Err: it couldn't be asked, and nothing is declared.
pub fn count(
    person: &str,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Vec<LeftBehind>, String> {
    let shape = shape(&ask(&script(&shape_query(person)))?)?;
    let plans: Vec<(&Spec, Plan)> = SPECS
        .iter()
        .map(|spec| (spec, plan(spec, &shape, person)))
        .collect();
    let questions: Vec<String> = plans
        .iter()
        .filter_map(|(spec, plan)| match plan {
            Plan::Asked(condition) => Some(format!(
                "select {} || count(*) from \"{}\" where {condition}",
                literal(&format!("{}=", spec.table)),
                spec.table
            )),
            _ => None,
        })
        .collect();
    let mut counted = BTreeMap::new();
    if !questions.is_empty() {
        let answer = ask(&script(&questions.join(" union all ")))?;
        for line in answer
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
        {
            let (table, rows) = line
                .split_once('=')
                .and_then(|(table, rows)| Some((table.to_owned(), rows.parse::<u64>().ok()?)))
                .ok_or_else(|| "its database answered a count that can't be read".to_owned())?;
            counted.insert(table, rows);
        }
    }
    plans
        .iter()
        .map(|(spec, plan)| {
            let rows = match plan {
                Plan::NotCounted => None,
                Plan::None => Some(0),
                Plan::Asked(_) => Some(
                    *counted
                        .get(spec.table)
                        .ok_or_else(|| format!("{} wasn't counted", spec.table))?,
                ),
            };
            Ok(LeftBehind {
                table: spec.table.to_owned(),
                rows,
            })
        })
        .collect()
}

/// The person whose OpenBot this is, from who uses it (`scv1_tables::people_query`'s answer): its
/// one user. None when it has none or more than one.
pub fn sole_person(people: &str) -> Option<String> {
    let users: BTreeSet<&str> = people
        .lines()
        .filter_map(|line| line.trim().strip_prefix("user="))
        .filter(|id| !id.is_empty())
        .collect();
    match users.into_iter().collect::<Vec<_>>().as_slice() {
        [one] => Some((*one).to_owned()),
        _ => None,
    }
}

/// A table as the person reads it: the list's words for it (`scv1_tables`), starting with a capital.
pub fn label(table: &str) -> String {
    let words = tables()
        .get(table)
        .and_then(|entry| entry.said.clone())
        .unwrap_or_else(|| table.replace('_', " "));
    let mut letters = words.chars();
    match letters.next() {
        Some(first) => first.to_uppercase().chain(letters).collect(),
        None => words,
    }
}

/// What stays, a line each: every table that holds rows, or may (`rows: null`), with how many.
pub fn items(entries: &[LeftBehind]) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.rows != Some(0))
        .map(|entry| match entry.rows {
            Some(rows) => format!("{}: {rows}", label(&entry.table)),
            None => format!("{}: not counted", label(&entry.table)),
        })
        .collect()
}

/// Said above what stays, before anything is removed.
pub const STAYS: &str = "OpenBot Cloud doesn't take these from this computer. Copy what you want \
     to keep from OpenBot here before it is removed, then confirm.";

/// Said when the export declared nothing of what stays.
pub const NOT_DECLARED: &str = "OpenBot couldn't count what stays on this computer. Approval \
     rules, network limits, your Chief of Staff, connected accounts, saved logins and keys don't \
     come to OpenBot Cloud. Copy what you want to keep from OpenBot here before it is removed, then \
     confirm.";

/**
What keeps this OpenBot on the computer until the person confirms, as a note that asks them to act
first (`MoveNote::act_first`): every table the export declared with rows, or not counted, and every
one of `SPECS` it didn't declare at all. An export that declared nothing (`None`) is a note too. None
only when every table was counted with no rows.
*/
pub fn stays(declared: Option<&[LeftBehind]>) -> Option<MoveNote> {
    let Some(declared) = declared else {
        return Some(MoveNote {
            text: NOT_DECLARED.to_owned(),
            items: Vec::new(),
            act_first: true,
            records: Vec::new(),
            unlisted: false,
        });
    };
    let mut every: Vec<LeftBehind> = SPECS
        .iter()
        .map(|spec| LeftBehind {
            table: spec.table.to_owned(),
            rows: declared
                .iter()
                .find(|entry| entry.table == spec.table)
                .and_then(|entry| entry.rows),
        })
        .collect();
    every.extend(
        declared
            .iter()
            .filter(|entry| !SPECS.iter().any(|spec| spec.table == entry.table))
            .cloned(),
    );
    let items = items(&every);
    (!items.is_empty()).then(|| MoveNote {
        text: STAYS.to_owned(),
        items,
        act_first: true,
        records: Vec::new(),
        unlisted: false,
    })
}

/// Said above what stays when only its local Platform holds any of it.
pub const PLATFORM_STAYS: &str = "These don't move, and are deleted when your earlier OpenBot is \
     removed. Copy what you want to keep, then confirm.";

/// `staying` with what else stays: of the source's local Platform (`Here::stays_in_platform`), and
/// the files that changed after they were copied (`Here::changed_since_copied`). Each line once.
pub fn with_platform(staying: Option<MoveNote>, mut items: Vec<String>) -> Option<MoveNote> {
    if let Some(note) = &staying {
        items.retain(|item| !note.items.contains(item));
    }
    if items.is_empty() {
        return staying;
    }
    let mut note = staying.unwrap_or_else(|| MoveNote {
        text: PLATFORM_STAYS.to_owned(),
        items: Vec::new(),
        act_first: true,
        records: Vec::new(),
        unlisted: false,
    });
    note.items.extend(items);
    Some(note)
}

/// Said above what stays when the person went on without what couldn't be moved
/// (`Waiting::couldnt_read`): nothing of it is deleted until they remove the earlier OpenBot.
pub const WENT_ON_STAYS: &str =
    "These couldn't be moved, or OpenBot couldn't check them. They are \
     still in your earlier OpenBot on this computer, and are deleted when you remove it. Copy what \
     you want to keep first.";

/// `staying` for a move that goes on without `couldnt_read`: named first, with what else stays.
pub fn went_on_without(staying: Option<MoveNote>, couldnt_read: &[String]) -> Option<MoveNote> {
    let mut note = with_platform(None, couldnt_read.to_vec())?;
    note.text = WENT_ON_STAYS.to_owned();
    with_platform(
        Some(note),
        staying.map(|note| note.items).unwrap_or_default(),
    )
}

/// The declaration a manifest already carries (`leftBehind`), when it carries one that can be read.
pub fn declared_in(manifest: &Value) -> Option<Vec<LeftBehind>> {
    serde_json::from_value(manifest.get("leftBehind")?.clone()).ok()
}

fn sha256(bytes: &[u8]) -> String {
    crate::move_to_cloud::hex(&Sha256::digest(bytes))
}

/**
An export to OpenBot Cloud that declares what stays (`leftBehind`): once it is ready, its manifest
(part 1) is read, and, where its server declared nothing, `read` counts the person's rows and the
manifest is written again with them. Every other part is the inner export's own. A count or a read
that fails declares nothing (`left_behind` None), and the manifest goes as it was.
*/
pub struct WithLeftBehind<L, R> {
    pub inner: L,
    pub read: R,
    /// What was declared, once the export was ready: None until then, or when nothing was.
    declared: Option<Vec<LeftBehind>>,
    /// Part 1 written again, with its new size and digest.
    manifest: Option<(Part, Vec<u8>)>,
    ready: bool,
}

impl<L, R> WithLeftBehind<L, R> {
    pub fn new(inner: L, read: R) -> Self {
        Self {
            inner,
            read,
            declared: None,
            manifest: None,
            ready: false,
        }
    }
}

impl<L: Local, R: FnMut(&str) -> Result<Vec<LeftBehind>, String>> WithLeftBehind<L, R> {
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

    fn declare(&mut self, export: &Export) -> Result<(), String> {
        let first = export
            .parts
            .iter()
            .find(|part| part.number == 1)
            .cloned()
            .ok_or("the export has no manifest")?;
        let bytes = self.whole(&export.id, &first)?;
        let mut manifest: Value = serde_json::from_slice(&bytes)
            .map_err(|error| format!("the export's manifest isn't readable: {error}"))?;
        if let Some(declared) = declared_in(&manifest) {
            log::info!(
                "[move] the export declares what stays ({} tables)",
                declared.len()
            );
            self.declared = Some(declared);
            return Ok(());
        }
        let Some(person) = manifest["sourcePersonId"].as_str().map(str::to_owned) else {
            log::warn!("[move] the export's manifest names no person: what stays isn't counted");
            return Ok(());
        };
        let declared = match (self.read)(&person) {
            Ok(declared) => declared,
            Err(detail) => {
                log::warn!("[move] what stays on this computer couldn't be counted: {detail}");
                return Ok(());
            }
        };
        manifest["leftBehind"] =
            serde_json::to_value(&declared).map_err(|error| error.to_string())?;
        let written = serde_json::to_vec(&manifest).map_err(|error| error.to_string())?;
        log::info!(
            "[move] the export declares what stays: {} of {} tables hold rows or weren't counted",
            items(&declared).len(),
            declared.len()
        );
        self.manifest = Some((
            Part {
                number: 1,
                bytes: written.len() as u64,
                sha256: sha256(&written),
            },
            written,
        ));
        self.declared = Some(declared);
        Ok(())
    }
}

impl<L: Local, R: FnMut(&str) -> Result<Vec<LeftBehind>, String>> Local for WithLeftBehind<L, R> {
    fn estimate(&mut self) -> Result<Estimate, String> {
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
        if !self.ready {
            // Declaring nothing is said to the person, and the removal waits on them (`stays`).
            if let Err(detail) = self.declare(&export) {
                log::warn!("[move] what stays on this computer couldn't be declared: {detail}");
                self.manifest = None;
                self.declared = None;
            }
            self.ready = true;
        }
        if let Some((written, _)) = &self.manifest {
            for part in export.parts.iter_mut().filter(|part| part.number == 1) {
                *part = written.clone();
            }
        }
        Ok(export)
    }

    fn download(&mut self, id: &str, part: u32, from: u64) -> Result<Vec<u8>, String> {
        match &self.manifest {
            Some((_, bytes)) if part == 1 => {
                Ok(bytes.get(from as usize..).unwrap_or_default().to_vec())
            }
            _ => self.inner.download(id, part, from),
        }
    }

    fn before_check(&mut self, dir: &std::path::Path) {
        self.inner.before_check(dir);
    }

    fn left_behind(&self) -> Option<Vec<LeftBehind>> {
        self.declared.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every table has words of its own for the person, and none is declared twice.
    #[test]
    fn every_table_is_named_in_words_once() {
        let mut seen = BTreeSet::new();
        for spec in SPECS {
            assert!(seen.insert(spec.table), "{} twice", spec.table);
            assert!(
                tables()
                    .get(spec.table)
                    .and_then(|entry| entry.said.as_deref())
                    .is_some(),
                "{} has no words",
                spec.table
            );
        }
        assert_eq!(SPECS.len(), 53);
    }

    /// Undeclared, a table left out of the declaration, and a table not counted each keep it until
    /// the person confirms; every table counted with no rows doesn't.
    #[test]
    fn whatever_isnt_counted_as_none_waits_for_the_person() {
        let none: Vec<LeftBehind> = SPECS
            .iter()
            .map(|spec| LeftBehind {
                table: spec.table.to_owned(),
                rows: Some(0),
            })
            .collect();
        assert_eq!(stays(Some(&none)), None);
        let undeclared = stays(None).unwrap();
        assert!(undeclared.act_first && undeclared.text == NOT_DECLARED);
        let short = stays(Some(&none[1..])).unwrap();
        assert!(short.act_first);
        assert_eq!(short.items, ["Your approval rules: not counted"]);
        let mut some = none.clone();
        some[12].rows = None;
        some[45].rows = Some(3);
        assert_eq!(
            stays(Some(&some)).unwrap().items,
            [
                "Where your Bots' computers may connect: not counted".to_owned(),
                format!("{}: 3", label("saved_logins")),
            ]
        );
    }
}
