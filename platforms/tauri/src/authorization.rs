//! Permits for sound capture. The crate itself does not ask for one before a capture starts, but the engine does: the
//! pinned engine 0.5.4 refuses to start without a permit (`engine_authorization_required`). Starting without one needs
//! an engine release that lifts this requirement. A [`PermitIssuer`] (for example [`SpeechServer`]) gets the permits.

use std::future::Future;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::Result;

/// What the engine wants signed. It holds no sound and nothing about the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizationRequest {
    pub native_instance_id: String,
    pub nonce: String,
    pub sequence: u64,
}

/// A server's short-lived approval of one [`AuthorizationRequest`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Permit {
    pub token: String,
    /// When to ask for the next one.
    pub renew_after: Duration,
}

/// Where permits come from. Implement it to ask through your own server.
pub trait PermitIssuer: Send + Sync + 'static {
    fn issue(
        &self,
        conversation_id: &str,
        request: &AuthorizationRequest,
    ) -> impl Future<Output = Result<Permit>> + Send;
}

/// Asks the Tellus speech server over HTTP (`POST /v1/audio-engine/capture/authorize`).
///
/// `token` is sent as a bearer token. A company API key must stay on a server, so give apps that customers run a
/// short-lived user token, or implement [`PermitIssuer`] with your own server.
#[cfg(feature = "speech-server")]
#[derive(Clone)]
pub struct SpeechServer {
    http: reqwest::Client,
    url: String,
    token: String,
}

#[cfg(feature = "speech-server")]
impl SpeechServer {
    pub fn new(url: impl Into<String>, token: impl Into<String>) -> SpeechServer {
        SpeechServer {
            http: reqwest::Client::new(),
            url: url.into(),
            token: token.into(),
        }
    }
}

#[cfg(feature = "speech-server")]
impl PermitIssuer for SpeechServer {
    async fn issue(&self, conversation_id: &str, request: &AuthorizationRequest) -> Result<Permit> {
        #[derive(Deserialize)]
        struct Reply {
            token: String,
            renew_after_ms: u64,
        }
        let body = serde_json::json!({
            "version": 1,
            "session_id": conversation_id,
            "engine": {
                "native_instance_id": request.native_instance_id,
                "nonce": request.nonce,
                "sequence": request.sequence,
            },
        });
        let answer = async {
            self.http
                .post(format!("{}/v1/audio-engine/capture/authorize", self.url))
                .bearer_auth(&self.token)
                .timeout(Duration::from_secs(20))
                .json(&body)
                .send()
                .await?
                .error_for_status()?
                .json::<Reply>()
                .await
        };
        let reply = answer
            .await
            .map_err(|error| crate::Error::new("engine_authorization_failed", error.to_string()))?;
        Ok(Permit {
            token: reply.token,
            renew_after: Duration::from_millis(reply.renew_after_ms),
        })
    }
}
