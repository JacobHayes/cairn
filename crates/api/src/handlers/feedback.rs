//! Feedback queue HTTP handlers (`/api/feedback` and `/api/admin/feedback`).

use axum::Json;
use axum::extract::{Extension, RawQuery, State};
use axum::http::StatusCode;
use cairn_schema::Actor;
use cairn_service::wire::{
    CreateFeedbackRequest, FeedbackDeletedResponse, FeedbackItemResponse, FeedbackList,
    FeedbackStatusFilter, ProblemCode, UpdateFeedbackRequest,
};
use cairn_service::{FEEDBACK_LIST_LIMIT_DEFAULT, FeedbackError};
use cairn_store::FeedbackStatus;

use super::Answer;
use crate::Api;
use crate::error::ApiError;
use crate::extract::{JsonBody, Path, segment};
use crate::query::{self, Params};

fn map_error(error: FeedbackError) -> ApiError {
    match error {
        FeedbackError::BadRequest(message) => ApiError::bad_request(message),
        FeedbackError::Forbidden(message) => ApiError::problem(ProblemCode::Forbidden, message),
        FeedbackError::NotFound(id) => ApiError::not_found(format!("feedback item #{id}")),
        FeedbackError::Service(inner) => ApiError::from(inner),
    }
}

fn parse_list_params(raw: Option<&str>) -> Result<(Option<FeedbackStatus>, u32), ApiError> {
    let params = Params::parse(raw, query::FEEDBACK_PARAMS)?;
    let filter: Option<FeedbackStatusFilter> = params.one("status")?;
    let status = match filter {
        None | Some(FeedbackStatusFilter::Open) => Some(FeedbackStatus::Open),
        Some(FeedbackStatusFilter::Resolved) => Some(FeedbackStatus::Resolved),
        Some(FeedbackStatusFilter::All) => None,
    };
    let limit: u32 = params.one("limit")?.unwrap_or(FEEDBACK_LIST_LIMIT_DEFAULT);
    Ok((status, limit))
}

/// `GET /api/feedback`: list the caller's own feedback items.
pub async fn list(
    RawQuery(raw): RawQuery,
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
) -> Answer<FeedbackList> {
    let (status, limit) = parse_list_params(raw.as_deref())?;
    let (items, counts) = api
        .service
        .list_feedback(&api.call(actor), status, limit)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackList {
        items: items.into_iter().map(Into::into).collect(),
        counts: counts.into(),
    }))
}

/// `POST /api/feedback`: submit a new page or element feedback item.
pub async fn create(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    JsonBody(body): JsonBody<CreateFeedbackRequest>,
) -> Result<(StatusCode, Json<FeedbackItemResponse>), ApiError> {
    let item = api
        .service
        .create_feedback(&api.call(actor), body)
        .await
        .map_err(map_error)?;
    Ok((
        StatusCode::CREATED,
        Json(FeedbackItemResponse { item: item.into() }),
    ))
}

/// `PATCH /api/feedback/{id}`: edit the caller's own feedback item.
pub async fn update(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<UpdateFeedbackRequest>,
) -> Answer<FeedbackItemResponse> {
    let id: u64 = segment(&id, "feedback id")?;
    let item = api
        .service
        .update_feedback(&api.call(actor), id, body)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackItemResponse { item: item.into() }))
}

/// `DELETE /api/feedback/{id}`: delete the caller's own feedback item.
pub async fn delete(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
) -> Answer<FeedbackDeletedResponse> {
    let id: u64 = segment(&id, "feedback id")?;
    api.service
        .delete_feedback(&api.call(actor), id)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackDeletedResponse { deleted: true, id }))
}

/// `GET /api/admin/feedback`: list all feedback items (admins only).
pub async fn admin_list(
    RawQuery(raw): RawQuery,
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
) -> Answer<FeedbackList> {
    let (status, limit) = parse_list_params(raw.as_deref())?;
    let (items, counts) = api
        .service
        .admin_list_feedback(&api.call(actor), status, limit)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackList {
        items: items.into_iter().map(Into::into).collect(),
        counts: counts.into(),
    }))
}

/// `PATCH /api/admin/feedback/{id}`: resolve, reopen, note, or edit any feedback item (admins only).
pub async fn admin_update(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
    JsonBody(body): JsonBody<UpdateFeedbackRequest>,
) -> Answer<FeedbackItemResponse> {
    let id: u64 = segment(&id, "feedback id")?;
    let item = api
        .service
        .admin_update_feedback(&api.call(actor), id, body)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackItemResponse { item: item.into() }))
}

/// `DELETE /api/admin/feedback/{id}`: delete any feedback item (admins only).
pub async fn admin_delete(
    State(api): State<Api>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<String>,
) -> Answer<FeedbackDeletedResponse> {
    let id: u64 = segment(&id, "feedback id")?;
    api.service
        .admin_delete_feedback(&api.call(actor), id)
        .await
        .map_err(map_error)?;
    Ok(Json(FeedbackDeletedResponse { deleted: true, id }))
}
