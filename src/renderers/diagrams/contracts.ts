export type EngineId = 'mermaid' | 'dot' | 'flow' | 'sequence';
export interface DiagramInput { source: string; engine: EngineId; theme?: 'light' | 'dark' }
export interface DiagramModel { diagramType: string; itemCount: number; edgeCount: number; warnings: string[] }
export interface DiagramOutput { model: DiagramModel; svg: string; parseMs: number; layoutMs: number; svgNodes: number }
export function validateInput(source: string): void {
  if (new TextEncoder().encode(source).length > 32768 || source.split('\n').length > 1000) throw new Error('DIAGRAM_INPUT_LIMIT');
}
export function validateModel(model: DiagramModel): void {
  if (![model.itemCount, model.edgeCount].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('MODEL_CONTRACT_CHANGED');
  if (model.itemCount > 200 || model.edgeCount > 400) throw new Error('DIAGRAM_MODEL_LIMIT');
}
