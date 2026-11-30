import { describe, it, expect } from 'vitest';
import { CommandRouter } from '../../src/app/command-router';

describe('product command routing', () => {
  it('coalesces native/keyboard echoes without closing the next document', () => {
    const calls: string[] = []; let time = 0;
    const router = new CommandRouter({ open: () => calls.push('open'), close: () => calls.push('close'), pin: () => calls.push('pin') }, () => time);
    router.dispatch({ command: 'close', operationId: 'key' }, 'keyboard');
    time = 10; router.dispatch({ command: 'close', operationId: 'menu' }, 'native');
    time = 20; router.dispatch({ command: 'close', operationId: 'key2' }, 'keyboard');
    time = 30; router.dispatch({ command: 'close', operationId: 'key2' }, 'keyboard');
    time = 500; router.dispatch({ command: 'close', operationId: 'menu2' }, 'native');
    expect(calls).toEqual(['close', 'close', 'close']);
  });

});
