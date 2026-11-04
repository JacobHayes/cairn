//! Bulk and import (ARCHITECTURE, HTTP API: Bulk and import): route files exported and
//! imported, an import being a proposal (A13).

use axum::Json;
use axum::extract::{Extension, RawQuery, State};
use axum::routing::{get, post};
use cairn_schema::{Actor, RouteFile, RouteId};

use super::{Answer, committed, proposals};
use crate::Api;
use crate::error::ApiError;
use crate::extract::{JsonBody, Path, segment};
use crate::query::{self, Params};
use cairn_service::wire::{ProblemCode, ProposalAnswer, RouteImport};

/// The bulk endpoints and their handlers.
pub fn served() -> crate::Served {
    use crate::endpoints as at;
    vec![
        (&at::IMPORT_ROUTE, post(import)),
        (&at::EXPORT_ROUTE, get(export)),
    ]
}

/// `POST /api/routes/{id}/import` (A13): a proposal opening a new route or its next version.
pub async fn import(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    JsonBody(request): JsonBody<RouteImport>,
) -> Answer<ProposalAnswer> {
    let route: RouteId = segment(&id, "route")?;
    let RouteImport { patch_id, file } = request;
    if file.route != route {
        let message = format!("the file is of route {}, not {route}", file.route);
        return Err(ApiError::problem(ProblemCode::TargetMismatch, message));
    }
    let logged_patch = patch_id.clone();
    let (service, call) = (api.service.clone(), api.call(actor));
    let imported =
        committed(async move { service.import_route(&call, patch_id, &file).await }).await?;
    let id = imported
        .as_ref()
        .ok()
        .map(|written| written.proposal_id().clone());
    proposals::drafted_written(&logged_patch, id.as_ref(), "import", imported)
}

/// `GET /api/routes/{id}/export` (A13): a version, the latest when none is asked for.
pub async fn export(
    State(api): State<Api>,
    Path(id): Path<String>,
    RawQuery(raw): RawQuery,
) -> Answer<RouteFile> {
    let route: RouteId = segment(&id, "route")?;
    let params = Params::parse(raw.as_deref(), query::EXPORT_PARAMS)?;
    let version = params.one("version")?;
    let file = api.service.export_route(&route, version).await?;
    file.map(Json).ok_or_else(|| match version {
        Some(version) => ApiError::not_found(format_args!("version {version} of route {route}")),
        None => ApiError::not_found(format_args!("route {route}")),
    })
}
