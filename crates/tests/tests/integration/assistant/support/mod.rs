//! What the assistant's tests share: the assistant over a fresh memory store with a scripted
//! loopback provider, the tool set beneath it, a clock the test sets, actors, and set-up written
//! through the service: the fixtures' route published and the vendor evaluation started.
#![allow(dead_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use cairn_assistant::chat::Chat;
use cairn_assistant::{Assistant, Target, TurnReply, assistant_agent};
use cairn_auth::Clock;
use cairn_mcp::{ToolError, ToolSet};
use cairn_schema::{Actor, Mutation, PublicOrigin, Scenario, Timestamp};
use cairn_service::{Capabilities, McpAccess, Parts, Service};
use cairn_store::{InProcessNotifier, MemoryStore};
use serde_json::{Value, json};

pub use super::provider::{KEY, Provider, Step};

/// The assistant over a fresh memory store, its provider's script, and what is beneath it.
pub struct World {
    pub assistant: Assistant,
    pub provider: Provider,
    pub tools: ToolSet,
    pub service: Service,
    pub store: Arc<MemoryStore>,
    now: Arc<AtomicI64>,
}

impl World {
    /// An empty deployment with the assistant, whose provider plays nothing yet.
    pub async fn new() -> Self {
        Self::with_faults(cairn_store::Faults::default()).await
    }

    /// As [`World::new`], calling the scripted provider in process for paused-clock tests.
    pub fn paused() -> Self {
        Self::paused_with_faults(cairn_store::Faults::default())
    }

    /// As [`World::new`], over a memory store whose commits `faults` can fail or hold.
    pub async fn with_faults(faults: cairn_store::Faults) -> Self {
        let provider = Provider::start().await;
        let chat = Chat::new(provider.config());
        Self::build(faults, provider, chat)
    }

    /// As [`World::with_faults`], calling the scripted provider in process for paused-clock
    /// tests.
    pub fn paused_with_faults(faults: cairn_store::Faults) -> Self {
        let provider = Provider::in_process();
        let chat = provider.chat();
        Self::build(faults, provider, chat)
    }

    fn build(faults: cairn_store::Faults, provider: Provider, chat: Chat) -> Self {
        let settings = crate::fixtures::settings();
        let store = Arc::new(MemoryStore::with_faults(faults));
        let service = Service::new(Parts {
            store: Arc::<MemoryStore>::clone(&store),
            notifier: Arc::new(InProcessNotifier::new()),
            settings,
            capabilities: Capabilities {
                auth: Vec::new(),
                assistant: true,
                mcp: McpAccess::closed("http://127.0.0.1/api/mcp"),
                version: "dev".to_owned(),
            },
        });
        let now = Arc::new(AtomicI64::new(0));
        let seconds = Arc::clone(&now);
        let clock =
            Clock::from_fn(move || Timestamp::from_second(seconds.load(Ordering::SeqCst)).unwrap());
        let assistant = Assistant::with_chat(
            service.clone(),
            Arc::<MemoryStore>::clone(&store),
            clock.clone(),
            PublicOrigin::new("http://127.0.0.1/"),
            chat,
        );
        let world = Self {
            assistant,
            provider,
            tools: ToolSet::new(
                service.clone(),
                clock,
                PublicOrigin::new("http://127.0.0.1/"),
            ),
            service,
            store,
            now,
        };
        world.set_clock("2026-10-01T14:00:00Z");
        world
    }

    /// Sets the clock to `at`, an RFC 3339 time.
    pub fn set_clock(&self, at: &str) {
        let at: Timestamp = at.parse().unwrap();
        self.now.store(at.as_second(), Ordering::SeqCst);
    }

    /// The clock's now.
    pub fn now(&self) -> Timestamp {
        Timestamp::from_second(self.now.load(Ordering::SeqCst)).unwrap()
    }

    /// Appends `steps` to the provider's script.
    pub fn script(&self, steps: impl IntoIterator<Item = Step>) {
        self.provider.script(steps);
    }

    /// One turn of `actor`'s conversation about `target`, which must run.
    pub async fn turn(&self, actor: &Actor, target: &Target, message: &str) -> TurnReply {
        let message = message.parse().unwrap();
        match self.assistant.turn(actor, target.clone(), message).await {
            Ok(reply) => reply,
            Err(error) => panic!("the turn did not run: {error}"),
        }
    }

    /// Calls the tool `name` as `actor`, which must succeed.
    pub async fn ok(&self, actor: &Actor, name: &str, arguments: Value) -> Value {
        match self.tools.call(actor, name, arguments).await {
            Ok(output) => output,
            Err(error) => panic!("{name}: {error}"),
        }
    }

    /// Calls the tool `name` as `actor`.
    pub async fn call(
        &self,
        actor: &Actor,
        name: &str,
        arguments: Value,
    ) -> Result<Value, ToolError> {
        self.tools.call(actor, name, arguments).await
    }

    /// The journey's current revision.
    pub async fn journey_revision(&self, journey: &str) -> u64 {
        let snapshot = self
            .ok(
                &user("u_reader"),
                "get_snapshot",
                json!({ "journey": journey }),
            )
            .await;
        snapshot["revision"].as_u64().unwrap()
    }

    /// The route's current revision, its draft included (0 when it does not exist).
    pub async fn route_revision(&self, route: &str) -> u64 {
        let route = self.service.route(&route.parse().unwrap()).await.unwrap();
        route.map_or(0, |route| u64::from(route.revision.get()))
    }

    /// Plays the vendor evaluation's first step: the shared people created, its route
    /// published, and `j_vendor_eval` started from its version 1, at revision 1.
    pub async fn vendor_journey(&self) {
        crate::fixtures::play_fixture(&self.service, "vendor-evaluation", Some(1)).await;
    }

    /// Plays the bake-off's first step, which starts its empty journey: the journey at
    /// revision 1, with no route.
    pub async fn empty_bakeoff(&self) {
        crate::fixtures::play_fixture(&self.service, "bake-off", Some(1)).await;
    }

    /// Opens the vendor evaluation's draft for editing, as `actor`: the route's revision
    /// after it.
    pub async fn open_vendor_draft(&self, actor: &Actor) -> u64 {
        let base = self.route_revision("vendor-evaluation").await;
        let open = json!({ "target": { "route": "vendor-evaluation" },
            "patch_id": "p_open_vendor_draft", "base_revision": base,
            "mutations": [{ "op": "open_draft", "source": "edit" }] });
        let opened = self.ok(actor, "apply_patch", open).await;
        opened["revision"].as_u64().unwrap()
    }
}

/// The mutations of a scenario step's patch, as JSON.
pub fn step_mutations(scenario: &Scenario, step: usize) -> Vec<Value> {
    let patch = &scenario.steps.as_slice()[step].patch;
    patch
        .mutations
        .as_slice()
        .iter()
        .map(|mutation| serde_json::to_value(mutation).unwrap())
        .collect()
}

/// The mutations a scenario step's proposal drafts, as JSON.
pub fn proposed_mutations(scenario: &Scenario, step: usize) -> Vec<Value> {
    let patch = &scenario.steps.as_slice()[step].patch;
    let Mutation::CreateProposal { proposal } = &patch.mutations.as_slice()[0] else {
        panic!("step {step} drafts no proposal");
    };
    proposal
        .mutations
        .as_slice()
        .iter()
        .map(|mutation| serde_json::to_value(mutation).unwrap())
        .collect()
}

/// A user acting directly.
pub fn user(name: &str) -> Actor {
    Actor {
        user: name.parse().unwrap(),
        agent: None,
    }
}

/// The assistant acting for `name` (H2).
pub fn assisting(name: &str) -> Actor {
    Actor {
        user: name.parse().unwrap(),
        agent: Some(assistant_agent()),
    }
}

/// The vendor evaluation journey as a target.
pub fn vendor_target() -> Target {
    Target::Journey("j_vendor_eval".parse().unwrap())
}

pub use crate::fixtures::scenario;
