const http = require('http');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const MESSAGE = process.env.MESSAGE;

const statusPath = '/usr/src/app/files/status.log';
const counterPath = '/usr/src/app/shared/counter.txt';
const infoFilePath = '/usr/src/app/config/information.txt';

function getPingsCount() {
  return new Promise((resolve) => {
    http.get('http://pingpong-svc:2347/pings', (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve(data.trim()));
    }).on('error', () => resolve('0'));
  });
}

function isPingpongAvailable() {
  return new Promise((resolve) => {
    let settled = false;

    const finish = (healthy) => {
      if (!settled) {
        settled = true;
        resolve(healthy);
      }
    };

    const request = http.get('http://pingpong-svc:2347/pings', (response) => {
      let data = '';

      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        data += chunk;
      });

      response.on('end', () => {
        finish(
          response.statusCode === 200 &&
          /^[0-9]+$/.test(data.trim())
        );
      });

      response.on('aborted', () => finish(false));
      response.on('error', () => finish(false));
    });

    request.setTimeout(2000, () => {
      request.destroy();
      finish(false);
    });

    request.on('error', () => finish(false));
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    const healthy = await isPingpongAvailable();

    res.writeHead(healthy ? 200 : 503, {
      'Content-Type': 'text/plain',
    });

    res.end(
      healthy ? 'Ping-pong is available' : 'Ping-pong is unavailable'
    );
    return;
  }

  if (
    req.method === 'GET' &&
    (
      req.url === '/' ||
      req.url === '/status'
    )
  ) {
    const status = fs.existsSync(statusPath)
      ? fs.readFileSync(statusPath, 'utf-8').trim()
      : 'No data yet';

    const pongs = await getPingsCount();

    const fileContent = fs.existsSync(infoFilePath)
      ? fs.readFileSync(infoFilePath, 'utf-8').trim()
      : 'no file';

    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(
      `file content: ${fileContent}\n` +
      `env variable: MESSAGE=${MESSAGE}\n` +
      `${status}.\n` +
      `Ping / Pongs: ${pongs}`
    );
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`Reader started in port ${PORT}`);
});
