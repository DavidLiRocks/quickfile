// Only a scalar title crosses the document configuration boundary. Security,
// loaders, CSS, layout, theme and engine globals always come from the app.
export function assertPassiveMermaid(source: string): void {
  // Mermaid uses '<' in ordinary reverse/bidirectional edges and inheritance.
  // Remove only those connector tokens for this HTML check; tag openers remain.
  const withoutConnectors = source.replace(/<(?:\|(?:--|\.\.)|[-=.]+[>ox]?)/g, '');
  if (/%%\{|\bclick\s|<|!\[|\bicon\s*\(|\b(?:img|icon)\s*:/im.test(withoutConnectors)) throw new Error('DIAGRAM_ACTIVE_CONTENT');
}
export function prepareMermaidSource(source:string):string {
  if(!/^\s*---(?:\r?\n)/.test(source)) return source;
  const match=source.match(/^\s*---\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
  if(!match) throw new Error('DIAGRAM_CONFIG_REJECTED');
  let title:string | undefined;
  for(const line of match[1].split(/\r?\n/).filter(line=>line.trim() && !/^\s*#/.test(line))) {
    const item=line.match(/^title:\s*(.*?)\s*$/);
    if(!item || title!==undefined) throw new Error('DIAGRAM_CONFIG_REJECTED');
    let value=item[1];
    if(value.startsWith('"')) {try {value=JSON.parse(value);} catch {throw new Error('DIAGRAM_CONFIG_REJECTED');}}
    else if(value.startsWith("'") && value.endsWith("'")) value=value.slice(1,-1).replaceAll("''","'");
    if(typeof value!=='string' || value.length>256 || /[<>\r\n]/.test(value)) throw new Error('DIAGRAM_CONFIG_REJECTED');
    title=value;
  }
  return title===undefined ? match[2] : `---\ntitle: ${JSON.stringify(title)}\n---\n${match[2]}`;
}
