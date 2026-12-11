// A stand-in for the 1Password helper: a real program that speaks the helper's protocol from a
// script, so the desktop's helper client is tested against a process. Built by
// `test_support::compile_fixture`, which is bare `rustc` with no crates: it parses no JSON.
//
// FAKE_1P_LOG: every request line read is appended here, verbatim, before it is answered.
// FAKE_1P_SCRIPT: the answers, one per line, used in order. These lines are directives instead:
//   @sleep <ms>   sleep, then go on to the next line
//   @exit         exit at once; the request just read gets no answer
//   @garbage      write a line that is not JSON
//   @not-utf8     write a line that is not UTF-8
//   @partial <t>  write <t> with no newline, then exit (a helper that dies mid-answer)
//   @extra <t>    straight after an answer line: write <t> as one more line, in the same write as
//                 the answer, that no request asked for. Several may follow one answer.
//   @then-exit    straight after an answer line (and its @extra lines): write that answer, then
//                 exit without reading another request. On its own, it is @exit.
// An exhausted script exits without answering.
//
// FAKE_1P_SCRIPT.pos: how many script lines have been used, directive lines included. Read when the
// fake starts and written before each thing it does with a line, so a restarted fake carries on
// exactly where the last one stopped, even one the desktop kills straight after an answer.
//
// A fake that cannot read its script or write its log panics. The desktop's tests let its stderr
// through, so the panic is seen rather than read as a helper that stopped answering.

use std::io::{BufRead, Write};

fn main() {
    let script_path = std::env::var("FAKE_1P_SCRIPT").expect("FAKE_1P_SCRIPT");
    let log_path = std::env::var("FAKE_1P_LOG").expect("FAKE_1P_LOG");
    let position_path = format!("{script_path}.pos");
    let script = std::fs::read_to_string(&script_path).expect("the script");
    let lines: Vec<&str> = script.lines().collect();
    let mut position: usize = std::fs::read_to_string(&position_path)
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0);
    let keep = |position: usize| {
        std::fs::write(&position_path, position.to_string()).expect("the position is writable")
    };
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for request in stdin.lock().lines() {
        let request = request.expect("a request line that is UTF-8");
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .expect("the log");
        writeln!(log, "{request}").expect("the log is writable");
        loop {
            let Some(line) = lines.get(position).copied() else {
                std::process::exit(0);
            };
            position += 1;
            if let Some(ms) = line.strip_prefix("@sleep ") {
                keep(position);
                std::thread::sleep(std::time::Duration::from_millis(ms.trim().parse().unwrap()));
                continue;
            }
            if line == "@exit" || line == "@then-exit" {
                keep(position);
                std::process::exit(0);
            }
            if let Some(text) = line.strip_prefix("@partial ") {
                keep(position);
                write!(stdout, "{text}").unwrap();
                stdout.flush().unwrap();
                std::process::exit(0);
            }
            let mut written: Vec<u8> = match line {
                "@garbage" => b"this is not JSON hunter2\n".to_vec(),
                "@not-utf8" => b"\xff\xfe hunter2\n".to_vec(),
                answer => format!("{answer}\n").into_bytes(),
            };
            while let Some(extra) = lines
                .get(position)
                .and_then(|next| next.strip_prefix("@extra "))
            {
                position += 1;
                written.extend_from_slice(format!("{extra}\n").as_bytes());
            }
            let then_exit = lines.get(position) == Some(&"@then-exit");
            if then_exit {
                position += 1;
            }
            keep(position);
            stdout.write_all(&written).unwrap();
            stdout.flush().unwrap();
            if then_exit {
                std::process::exit(0);
            }
            break;
        }
    }
}
