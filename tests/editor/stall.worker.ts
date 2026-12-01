// Deliberately unresponsive real worker: proves timeout kills synchronous execution.
globalThis.onmessage = () => { while (true) { /* finite test lifetime enforced by Worker.terminate */ } };
