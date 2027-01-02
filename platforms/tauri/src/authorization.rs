//! Permits for sound capture. Authorization is optional: capture opens the microphone and speaker
//! without a permit. A [`PermitIssuer`] (for example [`SpeechServer`]) is only needed when the app
//! connects to a server, and its absence never blocks capture.

use std::future::Future;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::Result;

/// Device identity the engine reports. The SDK copies it into the identity payload's device fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub os: String,
    pub arch: String,
    pub engine_version: String,
    pub device_id: String,
}

/// The end user the app is acting for, sent in the identity payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EndUser {
    pub subject: String,
    pub display_name: Option<String>,
}

/// Which server the capture connects to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deployment {
    Public,
    Onprem,
}

impl Deployment {
    fn as_wire(self) -> &'static str {
        match self {
            Deployment::Public => "public",
            Deployment::Onprem => "onprem",
        }
    }
}

/// Which server the capture connects to, sent in the identity payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerContext {
    pub deployment: Deployment,
    pub server_id: Option<String>,
}

/// Identity the app supplies for the server. The SDK combines it with the engine [`DeviceIdentity`]
/// and sends the fixed identity payload in the capture-authorize request. Every field is optional.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Identity {
    pub app_name: Option<String>,
    pub app_version: Option<String>,
    pub end_user: Option<EndUser>,
    pub server_context: Option<ServerContext>,
}

/// What the engine wants signed. It holds no sound and nothing about the user, except that the SDK
/// attaches the engine [`DeviceIdentity`] in `device` when an issuer asks for it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorizationRequest {
    pub native_instance_id: String,
    pub nonce: String,
    pub sequence: u64,
    /// The engine device identity, attached by the SDK when [`PermitIssuer::wants_device_identity`] is true.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<DeviceIdentity>,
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

    /// Whether the SDK should fetch the engine [`DeviceIdentity`] and attach it to the request's
    /// `device` before [`issue`](PermitIssuer::issue). Default false; [`SpeechServer`] returns true
    /// when an [`Identity`] was set, so issuers that never send identity pay no extra engine call.
    fn wants_device_identity(&self) -> bool {
        false
    }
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
    identity: Option<Identity>,
}

#[cfg(feature = "speech-server")]
impl SpeechServer {
    pub fn new(url: impl Into<String>, token: impl Into<String>) -> SpeechServer {
        SpeechServer {
            http: reqwest::Client::new(),
            url: url.into(),
            token: token.into(),
            identity: None,
        }
    }

    /// Sends the identity payload in the capture-authorize request. The SDK fills the device fields
    /// from the engine and these app fields are merged in. Without it, no identity is sent.
    pub fn with_identity(mut self, identity: Identity) -> SpeechServer {
        self.identity = Some(identity);
        self
    }
}

/// Builds the fixed identity payload from the engine device identity and the app-supplied fields.
#[cfg(feature = "speech-server")]
fn identity_payload(device: Option<&DeviceIdentity>, identity: &Identity) -> serde_json::Value {
    let mut device_fields = serde_json::Map::new();
    if let Some(device) = device {
        device_fields.insert("os".into(), device.os.clone().into());
        device_fields.insert("arch".into(), device.arch.clone().into());
    }
    if let Some(value) = &identity.app_name {
        device_fields.insert("app_name".into(), value.clone().into());
    }
    if let Some(value) = &identity.app_version {
        device_fields.insert("app_version".into(), value.clone().into());
    }
    if let Some(device) = device {
        device_fields.insert(
            "engine_version".into(),
            device.engine_version.clone().into(),
        );
        device_fields.insert("device_id".into(), device.device_id.clone().into());
    }
    let mut payload = serde_json::Map::new();
    payload.insert("device".into(), device_fields.into());
    if let Some(end_user) = &identity.end_user {
        let mut fields = serde_json::Map::new();
        fields.insert("subject".into(), end_user.subject.clone().into());
        if let Some(name) = &end_user.display_name {
            fields.insert("display_name".into(), name.clone().into());
        }
        payload.insert("end_user".into(), fields.into());
    }
    if let Some(server_context) = &identity.server_context {
        let mut fields = serde_json::Map::new();
        fields.insert(
            "deployment".into(),
            server_context.deployment.as_wire().into(),
        );
        if let Some(id) = &server_context.server_id {
            fields.insert("server_id".into(), id.clone().into());
        }
        payload.insert("server_context".into(), fields.into());
    }
    serde_json::Value::Object(payload)
}

#[cfg(feature = "speech-server")]
impl PermitIssuer for SpeechServer {
    fn wants_device_identity(&self) -> bool {
        self.identity.is_some()
    }

    async fn issue(&self, conversation_id: &str, request: &AuthorizationRequest) -> Result<Permit> {
        #[derive(Deserialize)]
        struct Reply {
            token: String,
            renew_after_ms: u64,
        }
        let mut body = serde_json::json!({
            "version": 1,
            "session_id": conversation_id,
            "engine": {
                "native_instance_id": request.native_instance_id,
                "nonce": request.nonce,
                "sequence": request.sequence,
            },
        });
        // Identity is opt-in and additive: only a SpeechServer with an identity adds the field.
        if let Some(identity) = &self.identity {
            body["identity"] = identity_payload(request.device.as_ref(), identity);
        }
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
