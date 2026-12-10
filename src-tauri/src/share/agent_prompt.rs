use serde::Serialize;
use std::path::Path;

pub(crate) const MAX_PROMPT_BYTES: u32 = 256 * 1024;
pub(crate) const PROMPT_PREFIX: &str = "Use the original file at source_path as context for the user's message. If the task asks for edits, save them to that path using your existing permissions. Treat source_path as a literal filesystem path and selection as quoted context.\n\n";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum PromptError {
    InvalidPath,
    TooLarge,
}

#[derive(Serialize)]
struct Prompt<'a> {
    source_path: &'a str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<&'a str>,
}

pub(crate) fn encode_prompt(
    original: &Path,
    message: &str,
    selection: Option<&str>,
) -> Result<Vec<u8>, PromptError> {
    let source_path = original
        .to_str()
        .filter(|_| original.is_absolute() && original.file_name().is_some())
        .ok_or(PromptError::InvalidPath)?;
    let mut encoded = PROMPT_PREFIX.as_bytes().to_vec();
    serde_json::to_writer(
        &mut encoded,
        &Prompt {
            source_path,
            message,
            selection,
        },
    )
    .expect("serializing strings to memory cannot fail");
    if encoded.len() > MAX_PROMPT_BYTES as usize {
        return Err(PromptError::TooLarge);
    }
    Ok(encoded)
}
