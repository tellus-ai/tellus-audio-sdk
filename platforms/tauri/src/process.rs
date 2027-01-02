//! One engine program. It speaks one JSON value per line on its standard input and output.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::oneshot;
use tokio::time::timeout;

use crate::{Error, Result};

pub(crate) const TIMEOUT: Duration = Duration::from_secs(30);
const PROTOCOL_VERSION: u64 = 1;

/// The requests that wait for a reply. `None` once the program has ended.
type Waiting = Arc<Mutex<Option<HashMap<String, oneshot::Sender<Value>>>>>;

pub(crate) enum Message {
    Event(Value),
    /// The program ended. Nothing follows.
    Ended(Error),
}

/// Dropping it closes the program's standard input: the engine then finishes its files and ends by itself, as it does
/// when the app dies.
pub(crate) struct Process {
    stdin: tokio::sync::Mutex<ChildStdin>,
    waiting: Waiting,
    next_id: AtomicU64,
    pub(crate) engine_version: String,
}

pub(crate) fn spawn(
    program: &Path,
    args: &[&OsStr],
) -> Result<(Child, ChildStdin, BufReader<ChildStdout>)> {
    let mut command = Command::new(program);
    command
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .spawn()
        .map_err(|error| Error::process(format!("cannot start {}: {error}", program.display())))?;
    let stdin = child.stdin.take().expect("opened as a pipe");
    let stdout = child.stdout.take().expect("opened as a pipe");
    Ok((child, stdin, BufReader::new(stdout)))
}

pub(crate) async fn ended(child: &mut Child) -> Error {
    Error::process(match child.wait().await {
        Ok(status) => format!("the engine ended ({status})"),
        Err(error) => format!("the engine ended ({error})"),
    })
}

impl Process {
    /// Starts the program and waits for its hello. `on_message` runs on the reader task, in the engine's order.
    pub(crate) async fn launch(
        program: &Path,
        args: &[&OsStr],
        mut on_message: impl FnMut(Message) + Send + 'static,
    ) -> Result<Process> {
        let (mut child, stdin, stdout) = spawn(program, args)?;
        let waiting: Waiting = Arc::new(Mutex::new(Some(HashMap::new())));
        let (greet, greeted) = oneshot::channel();
        let replies = waiting.clone();
        tokio::spawn(async move {
            let mut lines = stdout.lines();
            let mut greet = Some(greet);
            while let Ok(Some(line)) = lines.next_line().await {
                // A program that is killed can leave half a line behind.
                let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(event) = message.get_mut("event") {
                    on_message(Message::Event(event.take()));
                } else if let Some(response) = message.get_mut("response") {
                    let reply = response["id"].as_str().and_then(|id| {
                        let mut waiting = replies.lock().unwrap_or_else(PoisonError::into_inner);
                        waiting.as_mut()?.remove(id)
                    });
                    if let Some(reply) = reply {
                        // The caller may have stopped waiting.
                        let _ = reply.send(response["result"].take());
                    }
                } else if let Some(hello) = message.get_mut("hello")
                    && let Some(greet) = greet.take()
                {
                    let _ = greet.send(hello.take());
                }
            }
            replies
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            drop(greet);
            on_message(Message::Ended(ended(&mut child).await));
        });

        let hello = timeout(TIMEOUT, greeted)
            .await
            .map_err(|_| Error::process("the engine did not start in time"))?
            .map_err(|_| Error::process("the engine ended while it was starting"))?;
        if hello["protocolVersion"] != PROTOCOL_VERSION {
            let version = &hello["protocolVersion"];
            return Err(Error::process(format!(
                "the engine speaks protocol {version}, not {PROTOCOL_VERSION}"
            )));
        }
        Ok(Process {
            stdin: tokio::sync::Mutex::new(stdin),
            waiting,
            next_id: AtomicU64::new(1),
            engine_version: hello["engineVersion"]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
        })
    }

    /// Sends one command and returns its result.
    pub(crate) async fn call(&self, command: Value) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let mut line = json!({ "id": id, "command": command }).to_string();
        line.push('\n');
        let (reply, replied) = oneshot::channel();
        self.waiting
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_mut()
            .ok_or_else(|| Error::process("the engine has already ended"))?
            .insert(id, reply);
        let exchange = async {
            self.stdin
                .lock()
                .await
                .write_all(line.as_bytes())
                .await
                .map_err(|error| Error::process(format!("cannot write to the engine: {error}")))?;
            replied
                .await
                .map_err(|_| Error::process("the engine ended without a reply"))
        };
        let result = timeout(TIMEOUT, exchange)
            .await
            .map_err(|_| Error::process("the engine did not reply in time"))??;
        if result["status"] == "ok" {
            Ok(result)
        } else {
            Err(Error::from_engine(&result["error"]))
        }
    }
}
