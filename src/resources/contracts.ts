export interface ResourceDescriptor {
  readonly resourceToken: string;
  readonly resourceId: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly role: 'image' | 'style' | 'font';
}

export interface ResolvedResource {
  readonly resourceId: string;
  readonly url: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly role: 'image' | 'style' | 'font';
  readonly decodedNodes: number;
}
