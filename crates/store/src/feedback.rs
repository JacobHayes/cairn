//! User-submitted UI feedback records outside every domain (ARCHITECTURE, Store trait).
//! Each item is either page-level or anchored to one or more DOM elements, and lives in
//! the deployment's store for triage by admins and self-management by its author.

use std::str::FromStr;

use cairn_schema::{Timestamp, UserId};
use serde::{Deserialize, Serialize};

/// Whether a feedback item targets the whole page or one or more picked DOM elements.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackMode {
    /// Whole-page feedback.
    #[default]
    Page,
    /// Anchored to one or more DOM elements.
    Element,
}

impl FeedbackMode {
    /// The stored word.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            FeedbackMode::Page => "page",
            FeedbackMode::Element => "element",
        }
    }
}

impl FromStr for FeedbackMode {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text {
            "page" => Ok(FeedbackMode::Page),
            "element" => Ok(FeedbackMode::Element),
            other => Err(format!("{other:?} is not a feedback mode")),
        }
    }
}

/// The kind of feedback a person submitted.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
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

impl FeedbackCategory {
    /// The stored word.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            FeedbackCategory::Ux => "ux",
            FeedbackCategory::Bug => "bug",
            FeedbackCategory::Feature => "feature",
            FeedbackCategory::Other => "other",
        }
    }
}

impl FromStr for FeedbackCategory {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text {
            "ux" => Ok(FeedbackCategory::Ux),
            "bug" => Ok(FeedbackCategory::Bug),
            "feature" => Ok(FeedbackCategory::Feature),
            "other" => Ok(FeedbackCategory::Other),
            other => Err(format!("{other:?} is not a feedback category")),
        }
    }
}

/// Triage state of a feedback item.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize,
)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackStatus {
    /// Awaiting triage.
    #[default]
    Open,
    /// Resolved by an admin.
    Resolved,
}

impl FeedbackStatus {
    /// The stored word.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            FeedbackStatus::Open => "open",
            FeedbackStatus::Resolved => "resolved",
        }
    }
}

impl FromStr for FeedbackStatus {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        match text {
            "open" => Ok(FeedbackStatus::Open),
            "resolved" => Ok(FeedbackStatus::Resolved),
            other => Err(format!("{other:?} is not a feedback status")),
        }
    }
}

/// Bounding box of a picked DOM element in viewport pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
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

/// Browser viewport size when feedback was submitted.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ViewportSize {
    /// Viewport width in pixels.
    pub width: u32,
    /// Viewport height in pixels.
    pub height: u32,
}

/// One picked DOM element attached to a feedback item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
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
    /// Collapsed text snippet of the element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Bounding box at capture time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<ElementRect>,
}

/// A persisted feedback item.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FeedbackRecord {
    /// Auto-incrementing item number.
    pub id: u64,
    /// The user who submitted it.
    pub author_user: UserId,
    /// Display email or name of the author at submission time.
    pub author_email: String,
    /// Page or element mode.
    pub mode: FeedbackMode,
    /// Full page URL when submitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    /// Path and query string when submitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_path: Option<String>,
    /// First element's selector (mirrors `elements[0]` for quick inspection).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_selector: Option<String>,
    /// First element's tag name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_tag: Option<String>,
    /// First element's ARIA role.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_role: Option<String>,
    /// First element's text snippet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_text: Option<String>,
    /// First element's bounding box.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub element_rect: Option<ElementRect>,
    /// All picked elements, in selection order.
    #[serde(default)]
    pub elements: Vec<FeedbackElement>,
    /// Browser viewport dimensions at submission time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<ViewportSize>,
    /// Feedback category.
    pub category: FeedbackCategory,
    /// Author's comment.
    pub comment: String,
    /// Current triage status.
    pub status: FeedbackStatus,
    /// Optional admin resolution note.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolution_note: Option<String>,
    /// When the item was created.
    pub created_at: Timestamp,
    /// When the item was resolved, if resolved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<Timestamp>,
    /// Who resolved the item, if resolved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_by: Option<String>,
}

/// Input for creating a new feedback item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewFeedbackRecord {
    /// Submitting user.
    pub author_user: UserId,
    /// Author's email or display label.
    pub author_email: String,
    /// Page or element mode.
    pub mode: FeedbackMode,
    /// Full page URL.
    pub page_url: Option<String>,
    /// Path and query string.
    pub route_path: Option<String>,
    /// First element's selector.
    pub element_selector: Option<String>,
    /// First element's tag.
    pub element_tag: Option<String>,
    /// First element's role.
    pub element_role: Option<String>,
    /// First element's text.
    pub element_text: Option<String>,
    /// First element's rect.
    pub element_rect: Option<ElementRect>,
    /// All picked elements.
    pub elements: Vec<FeedbackElement>,
    /// Viewport dimensions.
    pub viewport: Option<ViewportSize>,
    /// Category.
    pub category: FeedbackCategory,
    /// Comment text.
    pub comment: String,
    /// Creation timestamp.
    pub created_at: Timestamp,
}

/// Open, resolved, and total counts for a feedback queue view.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FeedbackCounts {
    /// Open items.
    pub open: u32,
    /// Resolved items.
    pub resolved: u32,
    /// Total items.
    pub total: u32,
}

/// Filter for listing feedback items.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeedbackQuery {
    /// Optional status filter (`None` means all).
    pub status: Option<FeedbackStatus>,
    /// Optional author filter (`None` means all authors, for admins).
    pub author: Option<UserId>,
    /// Maximum items to return.
    pub limit: u32,
}

/// Fields to update on an existing feedback item.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FeedbackUpdate {
    /// New status, if changing.
    pub status: Option<FeedbackStatus>,
    /// Timestamp to record when resolving.
    pub resolved_at: Option<Timestamp>,
    /// Resolver identity to record when resolving.
    pub resolved_by: Option<String>,
    /// `Some(Some(text))` sets the note; `Some(None)` clears it; `None` leaves it unchanged.
    pub resolution_note: Option<Option<String>>,
    /// New comment, if changing.
    pub comment: Option<String>,
    /// New category, if changing.
    pub category: Option<FeedbackCategory>,
}
