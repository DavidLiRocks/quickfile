import type { TextPreviewFactory } from '../renderers/contracts';
import type { TextProductRendererOptions } from './text-product-renderers';

export function lazyTextProductRendererFactory(options: TextProductRendererOptions): TextPreviewFactory {
  let loading: Promise<typeof import('./text-product-renderers')> | undefined;
  let factory: TextPreviewFactory | undefined;
  let claimed = false;
  let disposed = false;

  const lazy: TextPreviewFactory = async (kind, context, previewOptions) => {
    context.signal.throwIfAborted();
    if (disposed) throw new DOMException('Text preview factory disposed', 'AbortError');
    if (!factory) {
      const { createTextProductRendererFactory } = await (loading ??= import('./text-product-renderers'));
      context.signal.throwIfAborted();
      if (disposed) throw new DOMException('Text preview factory disposed', 'AbortError');
      factory ??= createTextProductRendererFactory(options);
    }
    return factory(kind, context, previewOptions);
  };
  lazy.claimHost = () => {
    if (claimed || disposed) throw new Error('TEXT_PREVIEW_FACTORY_ALREADY_OWNED');
    claimed = true;
  };
  lazy.scheduleIdleTrim = (...args) => factory?.scheduleIdleTrim?.(...args);
  lazy.dispose = () => {
    disposed = true;
    return factory?.dispose?.();
  };
  return lazy;
}
