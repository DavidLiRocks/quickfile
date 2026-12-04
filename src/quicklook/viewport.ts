/** Match PreviewPresentation in the native controller, in logical points/CSS px.
 * Quick Look does not expose the invoking gesture. The host's rendered size
 * distinguishes its compact preview from the full preview panel. */
export function isFullPreview(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width >= 536 && height >= 400;
}
