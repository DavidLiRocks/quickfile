/** Worker-generated data attribute restored only in the isolated HTML page. */
export const htmlEventMarker = 'data-qf-html-events';
export const isHtmlEventAttribute = (name: string): boolean => /^on[a-z][a-z0-9]*$/.test(name);
