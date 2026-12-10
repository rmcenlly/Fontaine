//! Benchmark hooks. Active only when `FONTAINE_BENCH` is set; see scripts/bench/bench.ps1.

use serde::Serialize;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

static PROCESS_START: OnceLock<u64> = OnceLock::new();
static SETUP_DONE: OnceLock<u64> = OnceLock::new();

/// Called first thing in `run()`.
pub fn mark_process_start() {
    let _ = PROCESS_START.set(epoch_ms() as u64);
}

/// Called at the end of the Tauri setup hook.
pub fn mark_setup_done() {
    let _ = SETUP_DONE.set(epoch_ms() as u64);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BenchConfig {
    pub scenario: String,
    pub file: Option<String>,
    pub workspace: Option<String>,
}

pub fn config() -> Option<BenchConfig> {
    let scenario = std::env::var("FONTAINE_BENCH").ok()?;
    Some(BenchConfig {
        scenario,
        file: std::env::var("FONTAINE_BENCH_FILE").ok(),
        workspace: std::env::var("FONTAINE_BENCH_WORKSPACE").ok(),
    })
}

pub fn epoch_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn write_report(mut value: serde_json::Value) {
    if let Ok(out) = std::env::var("FONTAINE_BENCH_OUT") {
        if let Some(obj) = value.as_object_mut() {
            obj.entry("readyEpochMs")
                .or_insert(serde_json::json!(epoch_ms() as u64));
        }
        let _ = std::fs::write(out, serde_json::to_vec(&value).unwrap_or_default());
    }
}

/// Called from `app_ready`: the startup scenario's measurement point.
/// `marks` are epoch-ms timestamps from the frontend (navigation start, JS start, mount, paint).
/// Returns true when the app should exit now (the startup scenario).
pub fn on_ready(marks: Option<serde_json::Value>) -> bool {
    if let Some(cfg) = config() {
        if cfg.scenario == "startup" || cfg.scenario == "idle" {
            write_report(serde_json::json!({
                "scenario": cfg.scenario,
                "readyEpochMs": epoch_ms() as u64,
                "processStartEpochMs": PROCESS_START.get(),
                "setupDoneEpochMs": SETUP_DONE.get(),
                "marks": marks,
            }));
        }
        return cfg.scenario == "startup";
    }
    false
}

#[tauri::command]
pub fn bench_config() -> Option<BenchConfig> {
    config()
}

#[tauri::command]
pub fn bench_report(report: serde_json::Value) {
    write_report(report);
}
