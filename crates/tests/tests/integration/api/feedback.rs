//! Feedback API tests: user create/list/edit/delete, ownership 403, and admin triage queue.
#![cfg(test)]

mod in_process {
    use axum::http::{Method, StatusCode};
    use cairn_service::wire::{
        Caller, CreateFeedbackRequest, ElementRect, FeedbackCategory, FeedbackDeletedResponse,
        FeedbackElement, FeedbackItemResponse, FeedbackList, FeedbackMode, FeedbackStatus,
        UpdateFeedbackRequest, ViewportSize,
    };

    use crate::api::support::{self, World, get, post};

    fn sample_request(comment: &str, mode: FeedbackMode) -> CreateFeedbackRequest {
        let elements = if mode == FeedbackMode::Element {
            vec![FeedbackElement {
                selector: "[data-testid=\"home\"]".to_owned(),
                tag: Some("div".to_owned()),
                text: Some("Home".to_owned()),
                role: Some("region".to_owned()),
                rect: Some(ElementRect {
                    x: 10,
                    y: 20,
                    width: 300,
                    height: 40,
                }),
            }]
        } else {
            Vec::new()
        };
        CreateFeedbackRequest {
            mode,
            route_path: Some("/".to_owned()),
            page_url: Some("http://127.0.0.1/".to_owned()),
            element_selector: elements.first().map(|e| e.selector.clone()),
            element_tag: elements.first().and_then(|e| e.tag.clone()),
            element_text: elements.first().and_then(|e| e.text.clone()),
            element_role: elements.first().and_then(|e| e.role.clone()),
            element_rect: elements.first().and_then(|e| e.rect),
            elements,
            viewport: Some(ViewportSize {
                width: 1440,
                height: 900,
            }),
            category: FeedbackCategory::Bug,
            comment: comment.to_owned(),
        }
    }

    async fn patch_json(
        transport: &cairn_api::client::Transport,
        path: &str,
        body: &UpdateFeedbackRequest,
    ) -> cairn_api::client::Reply {
        let value = serde_json::to_value(body).unwrap();
        transport
            .send(Method::PATCH, path, Some(&value))
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn user_and_admin_feedback_lifecycle_and_permissions() {
        let world = World::start().await;
        let ann = world.signed_in("ann");
        let bob = world.signed_in("bob");

        let ann_caller: Caller = get(&ann, "/api/users/me").await;
        let bob_caller: Caller = get(&bob, "/api/users/me").await;
        assert!(ann_caller.is_admin);
        assert!(!bob_caller.is_admin);

        let bob_req = sample_request("Button clips on mobile", FeedbackMode::Element);
        let bob_item: FeedbackItemResponse =
            support::ok(&post(&bob, "/api/feedback", &bob_req).await);
        assert_eq!(bob_item.item.status, FeedbackStatus::Open);
        assert_eq!(bob_item.item.elements.len(), 1);

        let ann_req = sample_request("Need a filter on routes", FeedbackMode::Page);
        let ann_item: FeedbackItemResponse =
            support::ok(&post(&ann, "/api/feedback", &ann_req).await);

        let bob_list: FeedbackList = get(&bob, "/api/feedback?status=open").await;
        assert_eq!(bob_list.counts.open, 1);
        assert_eq!(bob_list.items[0].id, bob_item.item.id);

        // Non-admin cannot access admin triage queue or edit another user's item.
        let forbidden = bob
            .send(Method::GET, "/api/admin/feedback", None)
            .await
            .unwrap();
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);

        let hijack = UpdateFeedbackRequest {
            comment: Some("hijack".to_owned()),
            ..UpdateFeedbackRequest::default()
        };
        let edit_other = patch_json(
            &bob,
            &format!("/api/feedback/{}", ann_item.item.id),
            &hijack,
        )
        .await;
        assert_eq!(edit_other.status, StatusCode::FORBIDDEN);

        // Admin sees both items, resolves Bob's item with a note, then deletes Ann's item.
        let admin_list: FeedbackList = get(&ann, "/api/admin/feedback?status=all").await;
        assert_eq!(admin_list.counts.total, 2);

        let resolve = UpdateFeedbackRequest {
            status: Some(FeedbackStatus::Resolved),
            resolution_note: Some("Fixed in CSS".to_owned()),
            ..UpdateFeedbackRequest::default()
        };
        let resolved: FeedbackItemResponse = support::ok(
            &patch_json(
                &ann,
                &format!("/api/admin/feedback/{}", bob_item.item.id),
                &resolve,
            )
            .await,
        );
        assert_eq!(resolved.item.status, FeedbackStatus::Resolved);
        assert_eq!(
            resolved.item.resolution_note.as_deref(),
            Some("Fixed in CSS")
        );
        assert!(resolved.item.resolved_at.is_some());

        let del = ann
            .send(
                Method::DELETE,
                &format!("/api/admin/feedback/{}", ann_item.item.id),
                None,
            )
            .await
            .unwrap();
        let deleted: FeedbackDeletedResponse = support::ok(&del);
        assert!(deleted.deleted);
    }
}
