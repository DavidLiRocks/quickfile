export type EngineId = 'mermaid' | 'dot' | 'flow' | 'sequence';
export interface DiagramInput { source: string; engine: EngineId; theme?: 'light' | 'dark' }
export interface DiagramColors { foreground: string; background: string }
export function validateDiagramColors(colors: DiagramColors): void {
  const hex = /^#[0-9a-f]{6}$/i;
  if (!hex.test(colors?.foreground) || !hex.test(colors?.background)) throw new Error('IPC_PAYLOAD_INVALID');
}
export interface DiagramModel { diagramType: string; itemCount: number; edgeCount: number; warnings: string[] }
export interface DiagramOutput { model: DiagramModel; svg: string; parseMs: number; layoutMs: number; svgNodes: number }
export function validateInput(source: string): void {
  const bytes = new TextEncoder().encode(source).length;
  const lines = source.split('\n').length;
  if (bytes > 32768 || lines > 1000) {
    throw new Error(`DIAGRAM_INPUT_LIMIT: ${bytes} bytes, ${lines} lines (limit 32768 bytes, 1000 lines)`);
  }
}
export function validateModel(model: DiagramModel): void {
  if (![model.itemCount, model.edgeCount].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('MODEL_CONTRACT_CHANGED');
  if (model.itemCount > 200 || model.edgeCount > 400) {
    throw new Error(`DIAGRAM_MODEL_LIMIT: ${model.itemCount} items, ${model.edgeCount} edges (limit 200 items, 400 edges)`);
  }
}
