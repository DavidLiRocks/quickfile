# Security policy

QuickFile processes untrusted local documents. A document must not gain arbitrary
filesystem access, run native commands, or bypass the isolated preview boundary.
HTML and diagram sanitization, resource capabilities, and save conflict handling
are security-sensitive parts of the project.

Report a suspected vulnerability privately through the repository host's private
security-reporting feature. If it is unavailable, open an issue asking for a
private contact without publishing exploit details or private documents.

Include the QuickFile/macOS versions, affected file type, a minimal sanitized
reproduction, and the observed impact. Never upload credentials or proprietary
documents. Do not modify SIP or disable macOS security controls to reproduce a
problem.

The current 0.3 line is under development. Signing, notarization, and support
status are stated in each release's notes; a locally built ad-hoc signature is
not a notarized distribution.
