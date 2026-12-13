//! The OS keychain, with a deliberate no-op on Android.
//!
//! The desktop app stores the TMDB key here. If the platform keychain is
//! unavailable (a headless Linux session, for example), the caller falls back
//! to the encrypted-at-rest settings table and surfaces that in Settings.

const SERVICE: &str = "com.reelmind.client";
const USER: &str = "tmdb_api_key";

#[cfg(not(target_os = "android"))]
mod platform {
    use super::{SERVICE, USER};
    use std::sync::OnceLock;

    fn entry() -> Result<keyring::Entry, keyring::Error> {
        keyring::Entry::new(SERVICE, USER)
    }

    pub fn get() -> Option<String> {
        let value = entry().ok()?.get_password().ok()?;
        let trimmed = value.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    pub fn set(value: &str) -> Result<(), String> {
        entry()
            .map_err(|error| error.to_string())?
            .set_password(value)
            .map_err(|error| error.to_string())
    }

    pub fn delete() -> Result<(), String> {
        match entry() {
            Ok(entry) => match entry.delete_credential() {
                Ok(()) => Ok(()),
                Err(keyring::Error::NoEntry) => Ok(()),
                Err(error) => Err(error.to_string()),
            },
            Err(error) => Err(error.to_string()),
        }
    }

    pub fn available() -> bool {
        static AVAILABLE: OnceLock<bool> = OnceLock::new();
        *AVAILABLE.get_or_init(|| match entry() {
            Ok(entry) => match entry.get_password() {
                Ok(_) => true,
                Err(keyring::Error::NoEntry) => true,
                Err(_) => false,
            },
            Err(_) => false,
        })
    }
}

#[cfg(target_os = "android")]
mod platform {
    pub fn get() -> Option<String> {
        None
    }

    pub fn set(_value: &str) -> Result<(), String> {
        Err("the Android build stores the key in the local database".to_string())
    }

    pub fn delete() -> Result<(), String> {
        Ok(())
    }

    pub fn available() -> bool {
        false
    }
}

pub use platform::{available, delete, get, set};
