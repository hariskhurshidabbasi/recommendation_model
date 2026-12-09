const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { saveWatch, recentWatches } = require('./watch-db.cjs');
const port = Number(process.env.PORT ?? process.argv[2] ?? 3000);
const host = process.env.PORT ? '0.0.0.0' : '127.0.0.1';

const pages = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.mjs': ['app.mjs', 'text/javascript'],
  '/recommend.mjs': ['recommend.mjs', 'text/javascript'],
  '/samples.mjs': ['samples.mjs', 'text/javascript'],
};

function sendJson(response, status, data) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(data));
}

async function handleFeed(request, response) {
  const profile = request.headers['x-next-clip-profile'];
  const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,100}$/i.test(value);
  if (!validId(profile)) return sendJson(response, 400, { error: 'Missing profile' });
  if (request.method === 'GET' && ['/api/home', '/api/ranking-details'].includes(request.url)) {
    const now = Date.now();
    const [{ samples }, { recommendHome, measureWatchActivity }, sessions] = await Promise.all([
      import('./dist/samples.mjs'), import('./dist/recommend.mjs'), recentWatches(profile, now),
    ]);
    const ids = recommendHome(samples, sessions, 10, now).map(video => video.id);
    if (request.url === '/api/ranking-details') {
      return sendJson(response, 200, { ids, watches: measureWatchActivity(samples, sessions, now) });
    }
    return sendJson(response, 200, { ids });
  }
  if (request.method !== 'POST' || request.url !== '/api/watch') {
    return sendJson(response, 405, { error: 'Method unavailable' });
  }
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 4096) return sendJson(response, 413, { error: 'Request too large' });
  }
  let event;
  try {
    event = JSON.parse(body);
  } catch {
    return sendJson(response, 400, { error: 'Invalid watch event' });
  }
  if (!event || !validId(event.id) || !validId(event.session) || !validId(event.topic)
    || !Number.isFinite(event.duration) || !Number.isFinite(event.seconds)
    || event.seconds <= 0 || event.seconds > event.duration) {
    return sendJson(response, 400, { error: 'Invalid watch event' });
  }
  await saveWatch(profile, event);
  return sendJson(response, 200, { saved: true });
}

function sendVideo(file, request, response) {
  const location = path.join(__dirname, 'dist', 'media', file);
  fs.stat(location, (error, { size } = {}) => {
    if (error) return response.writeHead(404).end();
    const range = request.headers.range;
    const headers = { 'Content-Type': 'video/webm', 'Accept-Ranges': 'bytes' };
    let start = 0;
    let end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) {
        return response.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      }
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
      if (start > end || start >= size) {
        return response.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
      }
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    }
    headers['Content-Length'] = end - start + 1;
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === 'HEAD') return response.end();
    const stream = fs.createReadStream(location, { start, end });
    response.on('close', () => stream.destroy());
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  });
}

http.createServer((request, response) => {
  if (['/api/home', '/api/watch', '/api/ranking-details'].includes(request.url)) {
    handleFeed(request, response).catch(error => {
      console.error('Recommendation API:', error.message);
      if (!response.headersSent) sendJson(response, 500, { error: 'Watch database unavailable' });
    });
    return;
  }
  const media = /^\/media\/([a-z0-9-]+\.webm)$/.exec(request.url);
  if (media) return sendVideo(media[1], request, response);
  const page = pages[request.url];
  if (!Object.hasOwn(pages, request.url)) {
    response.writeHead(404).end();
    return;
  }
  const [file, type] = page;
  fs.readFile(path.join(__dirname, 'dist', file), (error, content) => {
    if (error) return response.writeHead(500).end();
    response.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
    response.end(content);
  });
}).listen(port, host, () => console.log(`Listening on http://${host}:${port}`));
