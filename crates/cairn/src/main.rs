//! `cairn`: the command line (ARCHITECTURE, Build, run, deploy). `serve` runs the API, MCP,
//! the assistant when configured, SSE, and the embedded UI on one port; `demo` serves the
//! sample journeys from memory with nothing to configure; `migrate` brings the database's
//! schema up to date; `config check` validates a configuration without starting anything;
//! `version` prints the version. Every command but `demo` and `version` reads the
//! configuration file named by `--config` or `CAIRN_CONFIG`, with environment overrides.

#![forbid(unsafe_code)]

use std::net::SocketAddr;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;

use axum::Router;
use cairn::config::{self, Config, Environment, env::CONFIG_VARIABLE};
use cairn::root::StartupError;
use cairn::{demo, root, telemetry};
use cairn_auth::{Accounts, Clock};
use cairn_store::{MemoryStore, Store};
use cairn_store_sqlite::SqliteStore;
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(
    name = "cairn",
    about = "Cairn: processes as graphs of work, for people and agents"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Serve the API, MCP, SSE, the assistant when configured, and the UI on one port.
    Serve(ConfigArgument),
    /// Serve the sample journeys from memory, signed in as a development user (or, with
    /// `--sign-in`, at a stub sign-in provider), with nothing to configure and nothing saved.
    Demo(DemoArgument),
    /// Create the database if absent and apply the migrations it lacks.
    Migrate(ConfigArgument),
    /// Configuration commands.
    Config {
        #[command(subcommand)]
        command: ConfigCommand,
    },
    /// Print the binary's version.
    Version,
}

#[derive(Subcommand)]
enum ConfigCommand {
    /// Validate the configuration, the auth providers included, without opening the
    /// database or listening.
    Check(ConfigArgument),
}

#[derive(clap::Args)]
struct ConfigArgument {
    /// The configuration file (TOML). Defaults to the `CAIRN_CONFIG` variable.
    #[arg(long, value_name = "FILE")]
    config: Option<PathBuf>,
}

#[derive(clap::Args)]
struct DemoArgument {
    /// The loopback address to listen on.
    #[arg(long, value_name = "ADDRESS", default_value = "127.0.0.1:8080")]
    listen: SocketAddr,
    /// Sign no one in as the development user: visitors sign in at the demo's stub
    /// sign-in provider, as on a host with an OIDC provider.
    #[arg(long)]
    sign_in: bool,
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    let outcome = match cli.command {
        Command::Version => {
            println!("cairn {}", cairn::VERSION);
            Ok(())
        }
        Command::Config {
            command: ConfigCommand::Check(argument),
        } => load(&argument).and_then(|config| check(&config)),
        Command::Migrate(argument) => load(&argument).and_then(|config| migrate(&config)),
        Command::Serve(argument) => load(&argument).and_then(|config| runtime(serve(config))),
        Command::Demo(argument) => {
            let visitors = if argument.sign_in {
                demo::Visitors::SignIn
            } else {
                demo::Visitors::DevUser
            };
            runtime(demo(argument.listen, visitors))
        }
    };
    match outcome {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("cairn: {error}");
            ExitCode::FAILURE
        }
    }
}

/// The configuration the argument or `CAIRN_CONFIG` names.
fn load(argument: &ConfigArgument) -> Result<Config, String> {
    let environment = Environment::from_process();
    let path = argument
        .config
        .clone()
        .or_else(|| environment.get(CONFIG_VARIABLE).map(PathBuf::from))
        .ok_or_else(|| format!("no configuration file: pass --config or set {CONFIG_VARIABLE}"))?;
    config::load(&path, &environment).map_err(|problems| problems.to_string())
}

fn runtime(work: impl Future<Output = Result<(), String>>) -> Result<(), String> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| format!("the runtime did not start: {error}"))?
        .block_on(work)
}

/// `config check`: the configuration and its auth providers, checked as `serve` would, over
/// a throwaway store, and summarized without secrets.
fn check(config: &Config) -> Result<(), String> {
    let accounts = Accounts::new(Arc::new(MemoryStore::new()), Clock::system());
    root::providers(config, &accounts)
        .map_err(|problems| root::StartupError::Providers(problems).to_string())?;
    let capabilities = root::capabilities(config);
    let providers: Vec<String> = capabilities
        .auth
        .iter()
        .map(|method| format!("{} ({:?})", method.name, method.kind))
        .collect();
    let hosts = cairn::host::AllowedHosts::new(&config.public_url, config.listen);
    println!("configuration valid");
    println!("database: {}", config.database.display());
    println!("listen: {}", config.listen);
    println!("public url: {}", config.public_url);
    println!(
        "hosts served: {}",
        hosts.names().collect::<Vec<_>>().join(", ")
    );
    println!("time zone: {}", config.timezone.as_str());
    println!("auth providers: {}", providers.join(", "));
    println!(
        "assistant: {}",
        if capabilities.assistant {
            "configured"
        } else {
            "none"
        }
    );
    Ok(())
}

/// `migrate`: opening the store creates the file if absent and applies every migration it
/// lacks, in one transaction.
fn migrate(config: &Config) -> Result<(), String> {
    SqliteStore::open(&config.database)
        .map_err(|error| format!("the database {}: {error}", config.database.display()))?;
    println!("migrated {}", config.database.display());
    Ok(())
}

/// `serve`, until SIGINT or SIGTERM.
async fn serve(config: Config) -> Result<(), String> {
    telemetry::init_logs();
    // Opened once: a failed open stops the process, and a supervisor restarts it.
    let store = SqliteStore::open(&config.database)
        .map_err(|error| stopped_by(&StartupError::Store(error)))?;
    run(&config, Arc::new(store), Router::new()).await
}

/// `demo`, until SIGINT or SIGTERM.
async fn demo(listen: SocketAddr, visitors: demo::Visitors) -> Result<(), String> {
    telemetry::init_logs();
    let config = demo::config(listen, visitors)?;
    let (store, routes) = demo::parts(&config).await?;
    run(&config, store, routes).await
}

async fn run(config: &Config, store: Arc<dyn Store>, beside: Router) -> Result<(), String> {
    telemetry::install_panic_policy();
    let metrics = telemetry::install_metrics().map_err(|error| error.to_string())?;
    root::serve(config, store, beside, metrics, stopped())
        .await
        .map_err(|error| stopped_by(&error))
}

fn stopped_by(error: &StartupError) -> String {
    tracing::error!(%error, "stopped");
    error.to_string()
}

/// Resolves on SIGINT or, on unix, SIGTERM.
async fn stopped() {
    let interrupt = async {
        // intentional-discard: failed ctrl_c handler registration still ends shutdown wait
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}
