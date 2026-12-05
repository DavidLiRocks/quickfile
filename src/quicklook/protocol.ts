/** Native input is separate from main-app settings and never carries file authority. */
export interface QuickLookEnvironment { systemAppearance: 'light' | 'dark'; preferredLanguages: readonly string[] }
export interface PreviewInput extends QuickLookEnvironment { requestId: string; name: string; text: string }
export interface EnvironmentInput extends QuickLookEnvironment { requestId: string }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
export function isRequestId(value: unknown): value is string { return typeof value === 'string' && uuid.test(value); }
export function isPreviewReply(value: unknown, requestId: string): value is { status: string; dataURL?: unknown } {
  return record(value) && value.requestId === requestId && typeof value.status === 'string';
}
export function isEnvironment(value: unknown): value is EnvironmentInput {
  return record(value) && isRequestId(value.requestId) && (value.systemAppearance === 'light' || value.systemAppearance === 'dark')
    && Array.isArray(value.preferredLanguages) && value.preferredLanguages.length <= 16
    && value.preferredLanguages.every(item => typeof item === 'string' && item.length <= 64 && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(item));
}
export function isPreviewInput(value: unknown): value is PreviewInput {
  return isEnvironment(value) && record(value) && typeof value.name === 'string' && value.name.length > 0
    && value.name.length <= 1024 && bytes(value.name) <= 1024 && !value.name.includes('\0')
    && typeof value.text === 'string' && value.text.length <= 5 * 1024 * 1024 && bytes(value.text) <= 5 * 1024 * 1024 && !value.text.includes('\0');
}
