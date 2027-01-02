//! A stand-in for `audio-host` and `screen-capture` that opens no device. The tests copy it into a kit under both names.
//!
//! It appends the commands and the images config it receives to `commands.jsonl` next to itself. The microphone
//! `unplug` reports a lost device after one chunk.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};

fn send(message: &Value) {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{message}").unwrap();
    out.flush().unwrap();
}

fn log(command: &Value) {
    let path = std::env::current_exe()
        .unwrap()
        .with_file_name("commands.jsonl");
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(path)
        .unwrap();
    file.write_all(format!("{command}\n").as_bytes()).unwrap();
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    match arguments.first().map(String::as_str) {
        Some("--images") => images(&serde_json::from_str(&arguments[1]).unwrap()),
        Some("--root") => screen(Path::new(&arguments[1])),
        _ => audio(),
    }
}

fn serve(mut handle: impl FnMut(&Value) -> Value) {
    send(
        &json!({ "hello": { "protocolVersion": 1, "engineVersion": "0.0.0", "capabilities": {} } }),
    );
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        log(&request["command"]);
        let mut result = handle(&request["command"]);
        if result.get("status").is_none() {
            result["status"] = json!("ok");
        }
        send(&json!({ "response": { "id": request["id"], "result": result } }));
    }
    log(&json!({ "type": "closed" }));
}

fn chunk(config: &Value, sequence: u32) -> Value {
    let (mic, speaker) = (
        &config["micEnabled"] == true,
        &config["speakerEnabled"] == true,
    );
    let (track, data) = match (mic, speaker) {
        (true, true) => (
            "microphone_speaker_mix",
            json!({ "microphone": "AAA=", "speaker": "AAA=", "mixed": "6AM=" }),
        ),
        (false, true) => ("system_audio", json!({ "system_audio": "6AM=" })),
        _ => ("microphone", json!({ "microphone": "6AM=" })),
    };
    json!({ "event": {
        "type": "chunk", "data": data, "trackSource": track, "codec": "pcm_s16le", "sampleRate": 48000,
        "sampleCount": 1, "durationMs": 10, "sample": sequence, "timestamp": 1_798_000_000_000_i64, "rms": 0.03,
        "sequence": sequence,
    }})
}

fn audio() {
    let running = Arc::new(AtomicBool::new(false));
    let (mut config, mut sequence, mut permitted) = (Value::Null, 0, false);
    serve(|command| match command["type"].as_str().unwrap() {
        "list_audio_devices" => {
            let source = command["source"].as_str().unwrap();
            json!({ "value": {
                "status": { "source": source, "code": "ready" },
                "devices": [{ "id": format!("{source}-1"), "label": "Built-in" }],
            }})
        }
        "create_capture" => {
            config = command["config"].clone();
            json!({})
        }
        "create_authorization_request" => {
            sequence += 1;
            json!({ "nativeInstanceId": "instance", "nonce": "nonce", "sequence": sequence })
        }
        "apply_authorization" => {
            permitted = true;
            json!({ "state": "authorized", "remainingMs": 1000 })
        }
        "start" if !permitted => json!({ "status": "error", "error": {
            "code": "engine_authorization_required", "message": "a permit is required",
        }}),
        "start" => {
            running.store(true, Ordering::SeqCst);
            let (running, config) = (running.clone(), config.clone());
            std::thread::spawn(move || {
                for sequence in 0.. {
                    if !running.load(Ordering::SeqCst) {
                        return;
                    }
                    send(&chunk(&config, sequence));
                    if config["micDeviceId"] == "unplug" {
                        return send(&json!({ "event": {
                            "type": "capture_error", "source": "mic", "code": "device_lost",
                            "message": "device lost", "recoverable": false,
                        }}));
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            });
            json!({})
        }
        "stop" => {
            running.store(false, Ordering::SeqCst);
            json!({})
        }
        "create_recording_audio_source" => json!({ "port": 4321, "token": "link" }),
        _ => json!({}),
    });
}

fn screen(root: &Path) {
    let mut file = PathBuf::new();
    let state = |state: Value| {
        send(&json!({ "event": { "type": "state", "snapshot": {
            "sessionId": "s1", "captureId": "c1", "state": state, "source": null, "profile": null,
        }}}));
    };
    let output = |file: &Path, interruption: Value| {
        json!({
            "file": file, "mediaDurationUs": 1_500_000, "firstFrame": null, "pauses": [], "stats": {},
            "interruption": interruption,
        })
    };
    serve(|command| match command["type"].as_str().unwrap() {
        "start" => {
            let label = command["config"]["output"]["label"].as_str().unwrap();
            file = root.join(format!("{label}.mp4"));
            state(json!({ "phase": "armed" }));
            json!({})
        }
        "open_gate" => {
            state(json!({ "phase": "recording" }));
            send(&json!({ "event": { "type": "stats", "sessionId": "s1", "stats": {} } }));
            let gone = json!({ "code": "source_ended", "detail": "display removed" });
            state(json!({ "phase": "finished", "output": output(&file, gone) }));
            json!({})
        }
        "stop" => json!({ "output": output(&file, Value::Null) }),
        _ => json!({}),
    });
}

/// `frameRate` 1 fails to start, 2 sends images and fails, and the others send images until the input closes.
fn images(config: &Value) {
    log(config);
    let failed = |code: &str| {
        send(&json!({ "event": { "type": "failed", "error": { "code": code, "detail": "why" } } }));
        std::process::exit(1);
    };
    if config["frameRate"] == 1 {
        failed("permission_denied");
    }
    send(&json!({ "event": {
        "type": "started", "engineVersion": "0.0.0", "size": { "width": 1920, "height": 1243 },
    }}));
    let (format, data) = match config.get("jpegQuality") {
        None => ("png", "iVBORw0KGgo="),
        Some(_) => ("jpeg", "/9j/2Q=="),
    };
    for sequence in 0..3 {
        send(&json!({ "event": {
            "type": "image", "sequence": sequence, "capturedAt": "299283378182291", format: data,
        }}));
    }
    if config["frameRate"] == 2 {
        failed("source_ended");
    }
    for _ in std::io::stdin().lock().lines() {}
    log(&json!({ "type": "closed" }));
}
