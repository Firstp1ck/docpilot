use crate::providers::Provider;
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};
#[derive(Clone, Debug, Hash, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheKey {
    pub provider: Provider,
    pub model: String,
    pub thinking_effort: Option<super::ThinkingEffort>,
    pub skill_hash: String,
    pub doc_id: String,
    pub block_id: String,
    pub offset: usize,
    pub context_hash: String,
}
#[derive(Default)]
pub struct CompletionCache {
    entries: VecDeque<(CacheKey, String, Instant)>,
}
impl CompletionCache {
    pub fn get(&mut self, key: &CacheKey) -> Option<String> {
        self.entries
            .retain(|(_, _, time)| time.elapsed() < Duration::from_secs(30));
        self.entries
            .iter()
            .find(|(k, _, _)| k == key)
            .map(|(_, v, _)| v.clone())
    }
    pub fn put(&mut self, key: CacheKey, value: String) {
        self.entries.retain(|(k, _, _)| k != &key);
        while self
            .entries
            .iter()
            .filter(|(k, _, _)| k.doc_id == key.doc_id)
            .count()
            >= 32
        {
            let index = self
                .entries
                .iter()
                .position(|(k, _, _)| k.doc_id == key.doc_id)
                .unwrap();
            self.entries.remove(index);
        }
        self.entries.push_back((key, value, Instant::now()));
    }
    pub fn invalidate(&mut self) {
        self.entries.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn expired_completions_are_removed_without_replay() {
        let key = CacheKey {
            provider: Provider::Claude,
            model: "m".into(),
            thinking_effort: None,
            skill_hash: "s".into(),
            doc_id: "d".into(),
            block_id: "b".into(),
            offset: 0,
            context_hash: "c".into(),
        };
        let mut cache = CompletionCache::default();
        cache.entries.push_back((
            key.clone(),
            "expired".into(),
            Instant::now() - Duration::from_secs(31),
        ));
        assert!(cache.get(&key).is_none());
        assert!(cache.entries.is_empty());
    }
}
