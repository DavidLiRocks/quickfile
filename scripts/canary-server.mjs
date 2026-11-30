import http from 'node:http';
let count = 0;
http.createServer((req,res) => {
  res.setHeader('Access-Control-Allow-Origin','*');
  if(req.url === '/reset') { count=0; res.end('ok'); }
  else if(req.url === '/count') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({count})); }
  else { count++; res.end('unexpected network request'); }
}).listen(17391,'127.0.0.1');
