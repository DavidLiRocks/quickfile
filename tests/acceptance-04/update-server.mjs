import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const [manifestFile, archiveFile, portText = '4417', scenario = 'ok'] = process.argv.slice(2);
const port = Number(portText);
const cases = ['ok', 'missing-manifest', 'rate-limited', 'interrupted', 'altered-archive'];
assert(manifestFile && archiveFile && Number.isInteger(port) && port > 1023 && port < 65536 && cases.includes(scenario),
  'update-server.mjs MANIFEST ARCHIVE [PORT=4417] [ok|missing-manifest|rate-limited|interrupted|altered-archive]');
const [manifest, archive] = await Promise.all([readFile(manifestFile), readFile(archiveFile)]);
const origin = `http://127.0.0.1:${port}`, archiveRoute = '/' + encodeURIComponent(path.basename(archiveFile));
const platform = JSON.parse(manifest).platforms?.['darwin-aarch64'];
if (platform) assert.equal(platform.url, origin + archiveRoute);
const altered = scenario === 'altered-archive' ? Buffer.from(archive) : null;
if (altered) altered[Math.floor(altered.length / 2)] ^= 1;

const server = createServer((request, response) => {
  let status = 404, data;
  if (request.method === 'GET' && request.url === '/latest.json') {
    status = scenario === 'missing-manifest' ? 404 : scenario === 'rate-limited' ? 429 : 200;
    if (status === 429) response.setHeader('Retry-After', '30');
    if (status === 200) {
      response.setHeader('Content-Type', 'application/json');
      data = manifest;
    }
  } else if (request.method === 'GET' && request.url === archiveRoute) {
    status = 200;
    data = altered ?? archive;
    response.setHeader('Content-Type', 'application/gzip');
  }
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), scenario, route: request.url, status }));
  response.setHeader('Cache-Control', 'no-store');
  response.writeHead(status, { 'Content-Length': data?.length ?? 0 });
  if (scenario === 'interrupted' && request.url === archiveRoute && status === 200) {
    response.write(data.subarray(0, Math.min(data.length - 1, 65536)), () => response.destroy());
  } else response.end(data);
});
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ endpoint: origin + '/latest.json', scenario })));
