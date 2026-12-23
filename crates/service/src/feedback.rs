//! User-submitted UI feedback operations: creating, listing, editing, resolving, and
//! deleting feedback items, enforcing ownership and deployment admin privileges.

use cairn_store::{
    FeedbackCategory, FeedbackCounts, FeedbackElement, FeedbackMode, FeedbackQuery, FeedbackRecord,
    FeedbackStatus, FeedbackUpdate, NewFeedbackRecord,
};

use crate::wire::{CreateFeedbackRequest, UpdateFeedbackRequest};
use crate::{Call, Service, ServiceError};

/// Maximum characters accepted in a feedback comment.
const FEEDBACK_COMMENT_CHARS_MAX: usize = 20_000;
/// Maximum characters accepted in a page URL.
const FEEDBACK_URL_CHARS_MAX: usize = 2_000;
/// Maximum characters accepted in a route path.
const FEEDBACK_ROUTE_CHARS_MAX: usize = 500;
/// Maximum characters accepted in a CSS selector.
const FEEDBACK_SELECTOR_CHARS_MAX: usize = 1_000;
/// Maximum characters accepted in an HTML tag name.
const FEEDBACK_TAG_CHARS_MAX: usize = 40;
/// Maximum characters accepted in an ARIA role.
const FEEDBACK_ROLE_CHARS_MAX: usize = 80;
/// Maximum characters accepted in an element text snippet.
const FEEDBACK_ELEMENT_TEXT_CHARS_MAX: usize = 200;
/// Maximum characters accepted in an admin resolution note.
const FEEDBACK_NOTE_CHARS_MAX: usize = 5_000;
/// Maximum picked DOM elements attached to one feedback item.
const FEEDBACK_ELEMENTS_MAX: usize = 25;
/// Default number of feedback items returned by a list query.
pub const FEEDBACK_LIST_LIMIT_DEFAULT: u32 = 200;
/// Maximum number of feedback items returned by a list query.
pub const FEEDBACK_LIST_LIMIT_MAX: u32 = 500;

/// What can go wrong with a feedback operation.
#[derive(Debug)]
pub enum FeedbackError {
    /// Malformed or missing input.
    BadRequest(String),
    /// Caller lacks permission (not the author or not a deployment admin).
    Forbidden(String),
    /// No feedback item with that id.
    NotFound(u64),
    /// Store failure.
    Service(ServiceError),
}

impl From<ServiceError> for FeedbackError {
    fn from(error: ServiceError) -> Self {
        FeedbackError::Service(error)
    }
}

impl From<cairn_store::StoreError> for FeedbackError {
    fn from(error: cairn_store::StoreError) -> Self {
        FeedbackError::Service(ServiceError::Store(error))
    }
}

fn clean_opt_text(input: Option<&str>, max_chars: usize) -> Option<String> {
    let trimmed = input?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(max_chars).collect())
}

fn clean_collapsed_text(input: Option<&str>, max_chars: usize) -> Option<String> {
    let collapsed = input?.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    Some(collapsed.chars().take(max_chars).collect())
}

fn validate_http_url(input: Option<&str>) -> Result<Option<String>, FeedbackError> {
    let Some(raw) = clean_opt_text(input, FEEDBACK_URL_CHARS_MAX) else {
        return Ok(None);
    };
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        Ok(Some(raw))
    } else {
        Err(FeedbackError::BadRequest(
            "page_url must be an http or https URL".to_owned(),
        ))
    }
}

fn clean_elements(request: &CreateFeedbackRequest) -> Result<Vec<FeedbackElement>, FeedbackError> {
    if request.mode != crate::wire::FeedbackMode::Element {
        return Ok(Vec::new());
    }
    let mut cleaned: Vec<FeedbackElement> = request
        .elements
        .iter()
        .take(FEEDBACK_ELEMENTS_MAX)
        .filter_map(|el| {
            let selector = clean_opt_text(Some(&el.selector), FEEDBACK_SELECTOR_CHARS_MAX)?;
            Some(FeedbackElement {
                selector,
                tag: clean_opt_text(el.tag.as_deref(), FEEDBACK_TAG_CHARS_MAX)
                    .map(|tag| tag.to_ascii_lowercase()),
                role: clean_opt_text(el.role.as_deref(), FEEDBACK_ROLE_CHARS_MAX),
                text: clean_collapsed_text(el.text.as_deref(), FEEDBACK_ELEMENT_TEXT_CHARS_MAX),
                rect: el.rect.map(Into::into),
            })
        })
        .collect();
    if cleaned.is_empty() {
        let selector = clean_opt_text(
            request.element_selector.as_deref(),
            FEEDBACK_SELECTOR_CHARS_MAX,
        )
        .ok_or_else(|| {
            FeedbackError::BadRequest(
                "element_selector or elements is required in element mode".to_owned(),
            )
        })?;
        cleaned.push(FeedbackElement {
            selector,
            tag: clean_opt_text(request.element_tag.as_deref(), FEEDBACK_TAG_CHARS_MAX)
                .map(|tag| tag.to_ascii_lowercase()),
            role: clean_opt_text(request.element_role.as_deref(), FEEDBACK_ROLE_CHARS_MAX),
            text: clean_collapsed_text(
                request.element_text.as_deref(),
                FEEDBACK_ELEMENT_TEXT_CHARS_MAX,
            ),
            rect: request.element_rect.map(Into::into),
        });
    }
    Ok(cleaned)
}

impl Service {
    async fn caller_email(&self, call: &Call) -> Result<String, ServiceError> {
        let logins = self.store.logins_of(&call.actor.user).await?;
        if let Some(email) = logins
            .iter()
            .find_map(|login| login.verified_emails.first())
        {
            return Ok(email.as_str().to_owned());
        }
        if let Some(name) = logins.iter().find_map(|login| login.name.as_ref()) {
            return Ok(name.as_str().to_owned());
        }
        Ok(call.actor.user.as_str().to_owned())
    }

    async fn require_admin(&self, call: &Call) -> Result<String, FeedbackError> {
        let logins = self.store.logins_of(&call.actor.user).await?;
        if !self.logins_are_admin(&logins) {
            return Err(FeedbackError::Forbidden(
                "deployment admin privileges are required".to_owned(),
            ));
        }
        Ok(self.caller_email(call).await?)
    }

    /// Creates a new feedback item authored by the caller.
    ///
    /// # Errors
    ///
    /// [`FeedbackError::BadRequest`] for invalid input, or a store failure.
    pub async fn create_feedback(
        &self,
        call: &Call,
        request: CreateFeedbackRequest,
    ) -> Result<FeedbackRecord, FeedbackError> {
        let comment = clean_opt_text(Some(&request.comment), FEEDBACK_COMMENT_CHARS_MAX)
            .ok_or_else(|| FeedbackError::BadRequest("comment is required".to_owned()))?;
        let page_url = validate_http_url(request.page_url.as_deref())?;
        let route_path = clean_opt_text(request.route_path.as_deref(), FEEDBACK_ROUTE_CHARS_MAX);
        let elements = clean_elements(&request)?;
        let first = elements.first().cloned();
        let author_email = self.caller_email(call).await?;
        let item = NewFeedbackRecord {
            author_user: call.actor.user.clone(),
            author_email,
            mode: FeedbackMode::from(request.mode),
            page_url,
            route_path,
            element_selector: first.as_ref().map(|el| el.selector.clone()),
            element_tag: first.as_ref().and_then(|el| el.tag.clone()),
            element_role: first.as_ref().and_then(|el| el.role.clone()),
            element_text: first.as_ref().and_then(|el| el.text.clone()),
            element_rect: first.as_ref().and_then(|el| el.rect),
            elements,
            viewport: request.viewport.map(Into::into),
            category: FeedbackCategory::from(request.category),
            comment,
            created_at: call.now,
        };
        Ok(self.store.create_feedback(item).await?)
    }

    /// Lists the caller's own feedback items and counts.
    ///
    /// # Errors
    ///
    /// Store failure.
    pub async fn list_feedback(
        &self,
        call: &Call,
        status: Option<FeedbackStatus>,
        limit: u32,
    ) -> Result<(Vec<FeedbackRecord>, FeedbackCounts), FeedbackError> {
        let query = FeedbackQuery {
            status,
            author: Some(call.actor.user.clone()),
            limit: limit.clamp(1, FEEDBACK_LIST_LIMIT_MAX),
        };
        let items = self.store.list_feedback(&query).await?;
        let counts = self.store.count_feedback(Some(&call.actor.user)).await?;
        Ok((items, counts))
    }

    /// Lists all feedback items and counts (deployment admins only).
    ///
    /// # Errors
    ///
    /// [`FeedbackError::Forbidden`] if caller is not an admin, or store failure.
    pub async fn admin_list_feedback(
        &self,
        call: &Call,
        status: Option<FeedbackStatus>,
        limit: u32,
    ) -> Result<(Vec<FeedbackRecord>, FeedbackCounts), FeedbackError> {
        let _ = self.require_admin(call).await?;
        let query = FeedbackQuery {
            status,
            author: None,
            limit: limit.clamp(1, FEEDBACK_LIST_LIMIT_MAX),
        };
        let items = self.store.list_feedback(&query).await?;
        let counts = self.store.count_feedback(None).await?;
        Ok((items, counts))
    }

    /// Updates a feedback item owned by the caller (comment and category only).
    ///
    /// # Errors
    ///
    /// [`FeedbackError::Forbidden`], [`FeedbackError::NotFound`], or [`FeedbackError::BadRequest`].
    pub async fn update_feedback(
        &self,
        call: &Call,
        id: u64,
        request: UpdateFeedbackRequest,
    ) -> Result<FeedbackRecord, FeedbackError> {
        if request.status.is_some() || request.resolution_note.is_some() {
            return Err(FeedbackError::Forbidden(
                "status and resolution_note can only be updated by an admin".to_owned(),
            ));
        }
        if request.comment.is_none() && request.category.is_none() {
            return Err(FeedbackError::BadRequest(
                "at least one field (comment, category) is required".to_owned(),
            ));
        }
        let existing = self
            .store
            .feedback(id)
            .await?
            .ok_or(FeedbackError::NotFound(id))?;
        if existing.author_user != call.actor.user {
            return Err(FeedbackError::Forbidden(
                "you can only edit your own feedback items".to_owned(),
            ));
        }
        let comment = match request.comment.as_deref() {
            Some(raw) => Some(
                clean_opt_text(Some(raw), FEEDBACK_COMMENT_CHARS_MAX).ok_or_else(|| {
                    FeedbackError::BadRequest("comment cannot be empty".to_owned())
                })?,
            ),
            None => None,
        };
        let update = FeedbackUpdate {
            status: None,
            resolved_at: None,
            resolved_by: None,
            resolution_note: None,
            comment,
            category: request.category.map(Into::into),
        };
        self.store
            .update_feedback(id, update)
            .await?
            .ok_or(FeedbackError::NotFound(id))
    }

    /// Deletes a feedback item owned by the caller.
    ///
    /// # Errors
    ///
    /// [`FeedbackError::Forbidden`] or [`FeedbackError::NotFound`].
    pub async fn delete_feedback(&self, call: &Call, id: u64) -> Result<(), FeedbackError> {
        let existing = self
            .store
            .feedback(id)
            .await?
            .ok_or(FeedbackError::NotFound(id))?;
        if existing.author_user != call.actor.user {
            return Err(FeedbackError::Forbidden(
                "you can only delete your own feedback items".to_owned(),
            ));
        }
        self.store.delete_feedback(id).await?;
        Ok(())
    }

    /// Updates any feedback item (deployment admins only).
    ///
    /// # Errors
    ///
    /// [`FeedbackError::Forbidden`], [`FeedbackError::NotFound`], or [`FeedbackError::BadRequest`].
    pub async fn admin_update_feedback(
        &self,
        call: &Call,
        id: u64,
        request: UpdateFeedbackRequest,
    ) -> Result<FeedbackRecord, FeedbackError> {
        let admin_email = self.require_admin(call).await?;
        if request.status.is_none()
            && request.resolution_note.is_none()
            && request.comment.is_none()
            && request.category.is_none()
        {
            return Err(FeedbackError::BadRequest(
                "at least one field (status, resolution_note, comment, category) is required"
                    .to_owned(),
            ));
        }
        let comment = match request.comment.as_deref() {
            Some(raw) => Some(
                clean_opt_text(Some(raw), FEEDBACK_COMMENT_CHARS_MAX).ok_or_else(|| {
                    FeedbackError::BadRequest("comment cannot be empty".to_owned())
                })?,
            ),
            None => None,
        };
        let resolution_note = request
            .resolution_note
            .as_deref()
            .map(|raw| clean_opt_text(Some(raw), FEEDBACK_NOTE_CHARS_MAX));
        let status = request.status.map(FeedbackStatus::from);
        let update = FeedbackUpdate {
            status,
            resolved_at: (status == Some(FeedbackStatus::Resolved)).then_some(call.now),
            resolved_by: (status == Some(FeedbackStatus::Resolved)).then_some(admin_email),
            resolution_note,
            comment,
            category: request.category.map(Into::into),
        };
        self.store
            .update_feedback(id, update)
            .await?
            .ok_or(FeedbackError::NotFound(id))
    }

    /// Deletes any feedback item (deployment admins only).
    ///
    /// # Errors
    ///
    /// [`FeedbackError::Forbidden`] or [`FeedbackError::NotFound`].
    pub async fn admin_delete_feedback(&self, call: &Call, id: u64) -> Result<(), FeedbackError> {
        let _ = self.require_admin(call).await?;
        if !self.store.delete_feedback(id).await? {
            return Err(FeedbackError::NotFound(id));
        }
        Ok(())
    }
}
