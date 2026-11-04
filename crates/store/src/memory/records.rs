//! The memory backend's records outside every domain.

use std::collections::BTreeMap;

use cairn_schema::{AgentId, ConversationId, Email, Slug, Timestamp, Title, UserId};

use crate::backend;
use crate::commit::StoreError;
use crate::feedback::{
    FeedbackCounts, FeedbackQuery, FeedbackRecord, FeedbackStatus, FeedbackUpdate,
    NewFeedbackRecord,
};
use crate::query::{Page, PageSize};
use crate::records::{
    AgentTokenRecord, AuthLogEntry, AuthLogQuery, ConversationRecord, ConversationSummary,
    LoggedAuthEntry, LoginRecord, OAuthStateRecord, SecretHash, SessionRecord, TourMark,
    TourRecord, UserRecord,
};

/// Auth state and conversations.
#[derive(Debug, Default)]
pub(super) struct Outside {
    users: BTreeMap<UserId, UserRecord>,
    pub(super) logins: BTreeMap<(Slug, Title), LoginRecord>,
    sessions: BTreeMap<SecretHash, SessionRecord>,
    oauth: BTreeMap<SecretHash, OAuthStateRecord>,
    tokens: BTreeMap<AgentId, AgentTokenRecord>,
    tours: BTreeMap<UserId, TourRecord>,
    auth_log: Vec<LoggedAuthEntry>,
    conversations: BTreeMap<ConversationId, ConversationRecord>,
    feedback: BTreeMap<u64, FeedbackRecord>,
    next_feedback_id: u64,
}

impl Outside {
    fn user_exists(&self, user: &UserId) -> Result<(), StoreError> {
        if self.users.contains_key(user) {
            Ok(())
        } else {
            Err(backend::no_such_user(user))
        }
    }

    pub fn put_user(&mut self, user: UserRecord) {
        self.users.insert(user.id.clone(), user);
    }

    pub fn user(&self, id: &UserId) -> Option<UserRecord> {
        self.users.get(id).cloned()
    }

    pub fn put_login(&mut self, login: LoginRecord) -> Result<(), StoreError> {
        self.user_exists(&login.user)?;
        let key = (login.provider.clone(), login.subject.clone());
        self.logins.insert(key, login);
        Ok(())
    }

    pub fn login(&self, provider: &Slug, subject: &Title) -> Option<LoginRecord> {
        self.logins
            .get(&(provider.clone(), subject.clone()))
            .cloned()
    }

    pub fn logins_of(&self, user: &UserId) -> Vec<LoginRecord> {
        let mine = self.logins.values().filter(|login| login.user == *user);
        mine.cloned().collect()
    }

    pub fn users_with_email(&self, email: &Email) -> Vec<UserId> {
        let verified = self
            .logins
            .values()
            .filter(|login| login.verified_emails.contains(email));
        verified
            .map(|login| login.user.clone())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    pub fn put_session(&mut self, session: SessionRecord) -> Result<(), StoreError> {
        self.user_exists(&session.user)?;
        self.sessions.insert(session.token_hash.clone(), session);
        Ok(())
    }

    pub fn session(&self, token_hash: &SecretHash, now: Timestamp) -> Option<SessionRecord> {
        let session = self.sessions.get(token_hash)?;
        (session.expires_at > now).then(|| session.clone())
    }

    pub fn remove_session(&mut self, token_hash: &SecretHash) -> bool {
        self.sessions.remove(token_hash).is_some()
    }

    pub fn put_oauth_state(&mut self, state: OAuthStateRecord) {
        self.oauth.insert(state.key_hash.clone(), state);
    }

    pub fn take_oauth_state(
        &mut self,
        key_hash: &SecretHash,
        now: Timestamp,
    ) -> Option<OAuthStateRecord> {
        let state = self.oauth.remove(key_hash)?;
        (state.expires_at > now).then_some(state)
    }

    pub fn remove_expired(&mut self, now: Timestamp) -> u64 {
        let before = self.sessions.len() + self.oauth.len();
        self.sessions.retain(|_, session| session.expires_at > now);
        self.oauth.retain(|_, state| state.expires_at > now);
        let removed = before - (self.sessions.len() + self.oauth.len());
        u64::try_from(removed).unwrap_or(u64::MAX)
    }

    pub fn put_agent_token(&mut self, token: AgentTokenRecord) -> Result<(), StoreError> {
        self.user_exists(&token.user)?;
        let digest_held = self
            .tokens
            .values()
            .any(|held| held.token_hash == token.token_hash && held.agent != token.agent);
        if digest_held {
            return Err(StoreError::Malformed(format!(
                "another agent token has the digest of {}'s",
                token.agent
            )));
        }
        self.tokens.insert(token.agent.clone(), token);
        Ok(())
    }

    pub fn agent_token(&self, token_hash: &SecretHash) -> Option<AgentTokenRecord> {
        let token = self
            .tokens
            .values()
            .find(|held| held.token_hash == *token_hash);
        token.cloned()
    }

    pub fn agent_tokens_of(&self, user: &UserId) -> Vec<AgentTokenRecord> {
        let mine = self.tokens.values().filter(|token| token.user == *user);
        mine.cloned().collect()
    }

    pub fn tour(&self, user: &UserId) -> Option<TourRecord> {
        self.tours.get(user).cloned()
    }

    pub fn put_tour(
        &mut self,
        record: TourRecord,
        expect: Option<&TourMark>,
    ) -> Result<Result<(), Option<TourRecord>>, StoreError> {
        self.user_exists(&record.user)?;
        let current = self.tours.get(&record.user);
        if current.map(TourRecord::mark).as_ref() != expect {
            return Ok(Err(current.cloned()));
        }
        self.tours.insert(record.user.clone(), record);
        Ok(Ok(()))
    }

    pub fn append_auth_log(&mut self, entry: AuthLogEntry) -> u64 {
        let seq = self.auth_log.last().map_or(0, |logged| logged.seq + 1);
        self.auth_log.push(LoggedAuthEntry { seq, entry });
        seq
    }

    pub fn auth_log(&self, query: &AuthLogQuery) -> Page<LoggedAuthEntry, u64> {
        let items: Vec<_> = self
            .auth_log
            .iter()
            .filter(|logged| query.after.is_none_or(|after| logged.seq > after))
            .filter(|logged| {
                query
                    .user
                    .as_ref()
                    .is_none_or(|user| logged.entry.user == *user)
            })
            .take(query.size.len() + 1)
            .cloned()
            .collect();
        Page::cut(items, query.size, |logged| logged.seq)
    }

    pub fn put_conversation(&mut self, conversation: ConversationRecord) -> Result<(), StoreError> {
        backend::check_conversation_size(&conversation)?;
        self.conversations
            .insert(conversation.id.clone(), conversation);
        Ok(())
    }

    pub fn conversation(&self, id: &ConversationId) -> Option<ConversationRecord> {
        self.conversations.get(id).cloned()
    }

    pub fn conversations_of(
        &self,
        user: &UserId,
        after: Option<&ConversationId>,
        size: PageSize,
    ) -> Page<ConversationSummary, ConversationId> {
        let items: Vec<_> = self
            .conversations
            .values()
            .filter(|conversation| conversation.user == *user)
            .filter(|conversation| after.is_none_or(|after| conversation.id > *after))
            .take(size.len() + 1)
            .map(ConversationRecord::summary)
            .collect();
        Page::cut(items, size, |summary| summary.id.clone())
    }

    pub fn remove_conversation(&mut self, id: &ConversationId) -> bool {
        self.conversations.remove(id).is_some()
    }

    pub fn create_feedback(&mut self, item: NewFeedbackRecord) -> FeedbackRecord {
        self.next_feedback_id += 1;
        let id = self.next_feedback_id;
        let record = FeedbackRecord {
            id,
            author_user: item.author_user,
            author_email: item.author_email,
            mode: item.mode,
            page_url: item.page_url,
            route_path: item.route_path,
            element_selector: item.element_selector,
            element_tag: item.element_tag,
            element_role: item.element_role,
            element_text: item.element_text,
            element_rect: item.element_rect,
            elements: item.elements,
            viewport: item.viewport,
            category: item.category,
            comment: item.comment,
            status: FeedbackStatus::Open,
            resolution_note: None,
            created_at: item.created_at,
            resolved_at: None,
            resolved_by: None,
        };
        self.feedback.insert(id, record.clone());
        record
    }

    pub fn feedback(&self, id: u64) -> Option<FeedbackRecord> {
        self.feedback.get(&id).cloned()
    }

    pub fn list_feedback(&self, query: &FeedbackQuery) -> Vec<FeedbackRecord> {
        let limit = usize::try_from(query.limit).unwrap_or(usize::MAX);
        self.feedback
            .values()
            .rev()
            .filter(|item| query.status.is_none_or(|status| item.status == status))
            .filter(|item| {
                query
                    .author
                    .as_ref()
                    .is_none_or(|author| item.author_user == *author)
            })
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn count_feedback(&self, author: Option<&UserId>) -> FeedbackCounts {
        let mut counts = FeedbackCounts::default();
        for item in self.feedback.values() {
            if author.is_some_and(|user| item.author_user != *user) {
                continue;
            }
            match item.status {
                FeedbackStatus::Open => counts.open = counts.open.saturating_add(1),
                FeedbackStatus::Resolved => counts.resolved = counts.resolved.saturating_add(1),
            }
        }
        counts.total = counts.open.saturating_add(counts.resolved);
        counts
    }

    pub fn update_feedback(&mut self, id: u64, change: FeedbackUpdate) -> Option<FeedbackRecord> {
        let record = self.feedback.get_mut(&id)?;
        if let Some(status) = change.status {
            record.status = status;
            match status {
                FeedbackStatus::Resolved => {
                    record.resolved_at = change.resolved_at;
                    record.resolved_by = change.resolved_by;
                }
                FeedbackStatus::Open => {
                    record.resolved_at = None;
                    record.resolved_by = None;
                }
            }
        }
        if let Some(note) = change.resolution_note {
            record.resolution_note = note;
        }
        if let Some(comment) = change.comment {
            record.comment = comment;
        }
        if let Some(category) = change.category {
            record.category = category;
        }
        Some(record.clone())
    }

    pub fn delete_feedback(&mut self, id: u64) -> bool {
        self.feedback.remove(&id).is_some()
    }
}
