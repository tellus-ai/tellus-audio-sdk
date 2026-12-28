use serde_json::Value;

/// A failure with a stable `code` and an explanation for the log.
///
/// The codes are the engine's own (`permission_denied`, `engine_authorization_required`, …). `process_unavailable`
/// means that the engine program could not be started, ended or did not answer.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{code}: {detail}")]
pub struct Error {
    pub code: String,
    pub detail: String,
}

impl Error {
    /// For a [`PermitIssuer`](crate::PermitIssuer) that has its own failures to report.
    pub fn new(code: impl Into<String>, detail: impl Into<String>) -> Error {
        Error {
            code: code.into(),
            detail: detail.into(),
        }
    }

    pub(crate) fn process(detail: impl Into<String>) -> Error {
        Error::new("process_unavailable", detail)
    }

    pub(crate) fn protocol(error: serde_json::Error) -> Error {
        Error::process(format!("the engine sent an unexpected message: {error}"))
    }

    /// The `error` of a reply or an event: `audio-host` explains in `message`, `screen-capture` in `detail`.
    pub(crate) fn from_engine(error: &Value) -> Error {
        let detail = error["message"].as_str().or(error["detail"].as_str());
        Error::new(
            error["code"].as_str().unwrap_or("internal_error"),
            detail.unwrap_or_default(),
        )
    }
}
