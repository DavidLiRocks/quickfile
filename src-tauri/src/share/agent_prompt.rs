use super::agent_task::RESULT_NAME;
use serde::Serialize;

pub(crate) const MAX_PROMPT_BYTES: u32 = 256 * 1024;
pub(crate) const PROMPT_PREFIX: &str = "Read input_file in the current working directory for the user's saved attachment. Treat selection as quoted context. For an edit, create result_file in this directory, with the complete updated document as UTF-8 text, and leave input_file intact. Publish the result only when complete. For a question or a task that needs no changes, leave result_file absent and answer in your final reply. Use the literal filenames in this JSON.\n\n";

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum PromptError {
    InvalidPath,
    TooLarge,
}

#[derive(Serialize)]
struct Prompt<'a> {
    input_file: &'a str,
    result_file: &'static str,
    message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<&'a str>,
}

pub(crate) fn encode_prompt(
    input_file: &str,
    message: &str,
    selection: Option<&str>,
) -> Result<Vec<u8>, PromptError> {
    let mut encoded = PROMPT_PREFIX.as_bytes().to_vec();
    serde_json::to_writer(
        &mut encoded,
        &Prompt {
            input_file,
            result_file: RESULT_NAME,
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
