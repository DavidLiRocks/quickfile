/** Keep native editing commands and let custom menus handle the event normally. */
export function preventWebViewMenu(event: MouseEvent): void {
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea'))) return;
  event.preventDefault();
}
