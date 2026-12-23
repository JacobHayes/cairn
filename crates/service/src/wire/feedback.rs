//! Wire types for user-submitted UI feedback (page-level and multi-element DOM-anchored).

use cairn_schema::{Timestamp, UserId};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Whether a feedback item targets the whole page or one or more picked DOM elements.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackMode {
    /// Whole-page feedback.
    #[default]
    Page,
    /// Anchored to one or more DOM elements.
    Element,
}

impl From<cairn_store::FeedbackMode> for FeedbackMode {
    fn from(mode: cairn_store::FeedbackMode) -> Self {
        match mode {
            cairn_store::FeedbackMode::Page => FeedbackMode::Page,
            cairn_store::FeedbackMode::Element => FeedbackMode::Element,
        }
    }
}

impl From<FeedbackMode> for cairn_store::FeedbackMode {
    fn from(mode: FeedbackMode) -> Self {
        match mode {
            FeedbackMode::Page => cairn_store::FeedbackMode::Page,
            FeedbackMode::Element => cairn_store::FeedbackMode::Element,
        }
    }
}

/// The kind of feedback submitted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackCategory {
    /// Usability or visual polish.
    #[default]
    Ux,
    /// Something broken.
    Bug,
    /// A requested capability.
    Feature,
    /// Anything else.
    Other,
}

impl From<cairn_store::FeedbackCategory> for FeedbackCategory {
    fn from(category: cairn_store::FeedbackCategory) -> Self {
        match category {
            cairn_store::FeedbackCategory::Ux => FeedbackCategory::Ux,
            cairn_store::FeedbackCategory::Bug => FeedbackCategory::Bug,
            cairn_store::FeedbackCategory::Feature => FeedbackCategory::Feature,
            cairn_store::FeedbackCategory::Other => FeedbackCategory::Other,
        }
    }
}

impl From<FeedbackCategory> for cairn_store::FeedbackCategory {
    fn from(category: FeedbackCategory) -> Self {
        match category {
            FeedbackCategory::Ux => cairn_store::FeedbackCategory::Ux,
            FeedbackCategory::Bug => cairn_store::FeedbackCategory::Bug,
            FeedbackCategory::Feature => cairn_store::FeedbackCategory::Feature,
            FeedbackCategory::Other => cairn_store::FeedbackCategory::Other,
        }
    }
}

/// Triage status of a feedback item.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackStatus {
    /// Open and awaiting triage.
    #[default]
    Open,
    /// Resolved by an admin.
    Resolved,
}

impl From<cairn_store::FeedbackStatus> for FeedbackStatus {
    fn from(status: cairn_store::FeedbackStatus) -> Self {
        match status {
            cairn_store::FeedbackStatus::Open => FeedbackStatus::Open,
            cairn_store::FeedbackStatus::Resolved => FeedbackStatus::Resolved,
        }
    }
}

impl From<FeedbackStatus> for cairn_store::FeedbackStatus {
    fn from(status: FeedbackStatus) -> Self {
        match status {
            FeedbackStatus::Open => cairn_store::FeedbackStatus::Open,
            FeedbackStatus::Resolved => cairn_store::FeedbackStatus::Resolved,
        }
    }
}

/// Status filter for listing feedback items.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackStatusFilter {
    /// Open items only.
    #[default]
    Open,
    /// Resolved items only.
    Resolved,
    /// All items regardless of status.
    All,
}

/// Bounding box of a picked DOM element in viewport pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ElementRect {
    /// Left edge in viewport pixels.
    pub x: i32,
    /// Top edge in viewport pixels.
    pub y: i32,
    /// Width in pixels.
    pub width: i32,
    /// Height in pixels.
    pub height: i32,
}

impl From<cairn_store::ElementRect> for ElementRect {
    fn from(rect: cairn_store::ElementRect) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }
}

impl From<ElementRect> for cairn_store::ElementRect {
    fn from(rect: ElementRect) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }
}

/// Browser viewport size at submission time.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ViewportSize {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
}

impl From<cairn_store::ViewportSize> for ViewportSize {
    fn from(size: cairn_store::ViewportSize) -> Self {
        Self {
            width: size.width,
            height: size.height,
        }
    }
}

impl From<ViewportSize> for cairn_store::ViewportSize {
    fn from(size: ViewportSize) -> Self {
        Self {
            width: size.width,
            height: size.height,
        }
    }
}

/// One picked DOM element attached to a feedback item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackElement {
    /// Stable CSS selector path.
    pub selector: String,
    /// Lowercase HTML tag name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// Explicit or implicit ARIA role.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Collapsed text snippet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Bounding box at capture time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<ElementRect>,
}

impl From<cairn_store::FeedbackElement> for FeedbackElement {
    fn from(el: cairn_store::FeedbackElement) -> Self {
        Self {
            selector: el.selector,
            tag: el.tag,
            role: el.role,
            text: el.text,
            rect: el.rect.map(Into::into),
        }
    }
}

impl From<FeedbackElement> for cairn_store::FeedbackElement {
    fn from(el: FeedbackElement) -> Self {
        Self {
            selector: el.selector,
            tag: el.tag,
            role: el.role,
            text: el.text,
            rect: el.rect.map(Into::into),
        }
    }
}

/// A feedback item returned by the API.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackItem {
    /// Item number.
    pub id: u64,
    /// Author's user id.
    pub author_user: UserId,
    /// Author's email or display name.
    pub author_email: String,
    /// Page or element mode.
    pub mode: FeedbackMode,
    /// Full page URL when submitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    /// Path and query string when submitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_path: Option<String>,
    /// First element's selector.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_selector: Option<String>,
    /// First element's tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_tag: Option<String>,
    /// First element's role.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_role: Option<String>,
    /// First element's text snippet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_text: Option<String>,
    /// First element's bounding box.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_rect: Option<ElementRect>,
    /// All picked elements.
    #[serde(default)]
    pub elements: Vec<FeedbackElement>,
    /// Browser viewport size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<ViewportSize>,
    /// Category.
    pub category: FeedbackCategory,
    /// Comment text.
    pub comment: String,
    /// Triage status.
    pub status: FeedbackStatus,
    /// Optional admin resolution note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_note: Option<String>,
    /// Creation timestamp.
    pub created_at: Timestamp,
    /// Resolution timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<Timestamp>,
    /// Resolver identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
}

impl From<cairn_store::FeedbackRecord> for FeedbackItem {
    fn from(record: cairn_store::FeedbackRecord) -> Self {
        Self {
            id: record.id,
            author_user: record.author_user,
            author_email: record.author_email,
            mode: record.mode.into(),
            page_url: record.page_url,
            route_path: record.route_path,
            element_selector: record.element_selector,
            element_tag: record.element_tag,
            element_role: record.element_role,
            element_text: record.element_text,
            element_rect: record.element_rect.map(Into::into),
            elements: record.elements.into_iter().map(Into::into).collect(),
            viewport: record.viewport.map(Into::into),
            category: record.category.into(),
            comment: record.comment,
            status: record.status.into(),
            resolution_note: record.resolution_note,
            created_at: record.created_at,
            resolved_at: record.resolved_at,
            resolved_by: record.resolved_by,
        }
    }
}

/// Queue counts by status.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackCounts {
    /// Open items.
    pub open: u32,
    /// Resolved items.
    pub resolved: u32,
    /// Total items.
    pub total: u32,
}

impl From<cairn_store::FeedbackCounts> for FeedbackCounts {
    fn from(counts: cairn_store::FeedbackCounts) -> Self {
        Self {
            open: counts.open,
            resolved: counts.resolved,
            total: counts.total,
        }
    }
}

/// Response for `GET /api/feedback` and `GET /api/admin/feedback`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackList {
    /// Matching feedback items, newest first.
    pub items: Vec<FeedbackItem>,
    /// Counts across open and resolved items in this scope.
    pub counts: FeedbackCounts,
}

/// Request body for `POST /api/feedback`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct CreateFeedbackRequest {
    /// Page or element mode.
    #[serde(default)]
    pub mode: FeedbackMode,
    /// Full http(s) page URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    /// Path and query string.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_path: Option<String>,
    /// First element's selector.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_selector: Option<String>,
    /// First element's tag.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_tag: Option<String>,
    /// First element's role.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_role: Option<String>,
    /// First element's text snippet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_text: Option<String>,
    /// First element's rect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_rect: Option<ElementRect>,
    /// Picked DOM elements.
    #[serde(default)]
    pub elements: Vec<FeedbackElement>,
    /// Viewport size.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<ViewportSize>,
    /// Category.
    #[serde(default)]
    pub category: FeedbackCategory,
    /// Feedback comment.
    pub comment: String,
}

/// Request body for `PATCH /api/feedback/{id}` and `PATCH /api/admin/feedback/{id}`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct UpdateFeedbackRequest {
    /// New status (admin only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<FeedbackStatus>,
    /// New resolution note (admin only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_note: Option<String>,
    /// Updated comment.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// Updated category.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<FeedbackCategory>,
}

/// Response wrapping a single feedback item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackItemResponse {
    /// The created or updated feedback item.
    pub item: FeedbackItem,
}

/// Response confirming feedback deletion.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FeedbackDeletedResponse {
    /// Always true.
    pub deleted: bool,
    /// Deleted item id.
    pub id: u64,
}
