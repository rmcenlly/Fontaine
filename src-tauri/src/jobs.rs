//! Cancellable background jobs. Every long operation takes a `job_id` chosen by the frontend;
//! starting a new Inquire query or closing a panel cancels the previous job by id. Workers poll the
//! token between files, so cancellation takes effect within one file's worth of work.

use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub struct Jobs {
    map: Mutex<HashMap<u64, CancelToken>>,
}

impl Jobs {
    /// Registers a job and returns its token. Reusing a live id cancels the old job first.
    pub fn start(&self, id: u64) -> CancelToken {
        let token = CancelToken::default();
        if let Some(old) = self.map.lock().insert(id, token.clone()) {
            old.cancel();
        }
        token
    }

    /// Removes a finished job (only if `token` is still the registered one).
    pub fn finish(&self, id: u64, token: &CancelToken) {
        let mut map = self.map.lock();
        if map.get(&id).is_some_and(|t| Arc::ptr_eq(&t.0, &token.0)) {
            map.remove(&id);
        }
    }

    pub fn cancel(&self, id: u64) {
        if let Some(t) = self.map.lock().remove(&id) {
            t.cancel();
        }
    }
}

#[tauri::command]
pub fn cancel_job(id: u64, jobs: tauri::State<'_, Jobs>) {
    jobs.cancel(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarting_an_id_cancels_the_old_job() {
        let jobs = Jobs::default();
        let a = jobs.start(1);
        let b = jobs.start(1);
        assert!(a.is_cancelled());
        assert!(!b.is_cancelled());
        jobs.finish(1, &a); // stale finish must not remove the new job
        jobs.cancel(1);
        assert!(b.is_cancelled());
    }
}
