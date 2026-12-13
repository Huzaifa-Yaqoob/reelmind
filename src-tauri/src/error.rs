use serde::{Serialize, Serializer};

/// One error type crosses the command boundary, and it always carries a sentence a person can read.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("the local database could not be opened: {0}")]
    Database(#[from] rusqlite::Error),

    #[error("a file could not be read or written: {0}")]
    Io(#[from] std::io::Error),

    #[error("the network request failed: {0}")]
    Network(#[from] reqwest::Error),

    #[error("{0}")]
    Message(String),
}

impl AppError {
    pub fn msg(message: impl Into<String>) -> Self {
        Self::Message(message.into())
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
