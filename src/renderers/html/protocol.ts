export interface FrameEnvelope {
  version: 1; sessionToken: string; generation: number; type: 'READY' | 'POSITION' | 'DIAGNOSTIC'; payload: Record<string, unknown>;
}
export function acceptFrameMessage(event: Pick<MessageEvent,'source'|'data'>, source: Window | null, token: string, generation: number): event is MessageEvent<FrameEnvelope> {
  if (!source || event.source !== source) return false;
  const d = event.data;
  if(!d || typeof d !== 'object' || d.version !== 1 || d.sessionToken !== token || d.generation !== generation) return false;
  if(!['READY','POSITION','DIAGNOSTIC'].includes(d.type) || !d.payload || typeof d.payload !== 'object' || Array.isArray(d.payload)) return false;
  if(Object.keys(d).some(k => !['version','sessionToken','generation','type','payload'].includes(k))) return false;
  if(d.type === 'POSITION' && (typeof d.payload.anchorId !== 'string' || d.payload.anchorId.length > 128 || !Number.isFinite(d.payload.top))) return false;
  try { if(JSON.stringify(d).length > 8192) return false; } catch { return false; }
  return true;
}
