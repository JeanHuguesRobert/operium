import http from 'node:http';

const publicOrigin = 'http://127.0.0.1:3037';
const server = http.createServer((req, res) => {
  const path = new URL(req.url, publicOrigin).pathname;
  const jmap = path === '/.well-known/jmap' || path === '/jmap' || path.startsWith('/jmap/');
  const session = path === '/jmap/session' && req.method === 'GET';
  const headers = { ...req.headers };
  delete headers.connection;
  if (jmap) headers.host = '127.0.0.1:8080';
  if (session) delete headers['accept-encoding'];

  const upstream = http.request({
    hostname: '127.0.0.1',
    port: jmap ? 8080 : 3038,
    method: req.method,
    path: req.url,
    headers
  }, reply => {
    if (!session || reply.statusCode !== 200) {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
      return;
    }
    const chunks = [];
    let size = 0;
    reply.on('data', chunk => {
      size += chunk.length;
      if (size > 1048576) {
        reply.destroy(new Error('Session response too large'));
        return;
      }
      chunks.push(chunk);
    });
    reply.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    reply.on('end', () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        for (const key of ['apiUrl', 'downloadUrl', 'uploadUrl', 'eventSourceUrl']) {
          if (typeof data[key] === 'string') {
            data[key] = data[key].replace(/^https?:\/\/[^/]+(?=\/jmap(?:\/|$))/, publicOrigin);
          }
        }
        const body = Buffer.from(JSON.stringify(data));
        const responseHeaders = { ...reply.headers, 'content-length': body.length, 'cache-control': 'no-store' };
        delete responseHeaders['content-encoding'];
        delete responseHeaders['transfer-encoding'];
        delete responseHeaders.etag;
        res.writeHead(200, responseHeaders);
        res.end(body);
      } catch {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      }
    });
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
});
server.listen(3037, '127.0.0.1');
