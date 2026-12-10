const http = require('http');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;

const NATS_URL = process.env.NATS_URL || 'nats://my-nats.nats.svc.cluster.local:4222';

let natsConnection;

const pool = new Pool({
  host: process.env.POSTGRES_HOST,
  port: Number(process.env.POSTGRES_PORT) || 5432,
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  database: process.env.POSTGRES_DB,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function initDb(retries = 30) {
  for (let i = 1; i <= retries; i++) {
    try {
      await pool.query(
        'CREATE TABLE IF NOT EXISTS todos (id SERIAL PRIMARY KEY, content VARCHAR(140) NOT NULL)'
      );

      await pool.query(
        'ALTER TABLE todos ADD COLUMN IF NOT EXISTS done BOOLEAN NOT NULL DEFAULT FALSE'
      );
      console.log('Database is ready');
      return;
    } catch (err) {
      console.log(`DB not ready (attempt ${i}/${retries}): ${err.message}`);
      await sleep(2000);
    }
  }
  throw new Error('Could not connect to the database');
}

async function initNats() {
  const { connect } = await import('@nats-io/transport-node');

  natsConnection = await connect({
    servers: NATS_URL,
    waitOnFirstConnect: true,
  });

  natsConnection.closed().then((err) => {
    if (err) {
      console.error(`NATS connection closed: ${err.message}`);
    }
  });

  console.log(`Connected to NATS at ${NATS_URL}`);
}

function publishTodoEvent(subject, todo) {
  try {
    natsConnection.publish(subject, JSON.stringify(todo));

    console.log(`Published ${subject} for todo id=${todo.id}`);
  } catch (err) {
    console.error(`Failed to publish ${subject}: ${err.message}`);
  }
}

function getBody(req) {
  return new Promise((resolve) => {
    let body = '';

    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => resolve(body));
  });
}

function logRequest(method, url, status, details = '') {
  console.log(
    `${new Date().toISOString()} ${method} ${url} -> ${status}${details ? ' ' + details : ''}`
  );
}

const server = http.createServer(async (req, res) => {
  try {
    if (
      req.method === 'GET' &&
      req.url === '/healthz'
    ) {
      await pool.query('SELECT 1');

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));

      logRequest('GET', '/healthz', 200, 'database connection ok');
      return;
    }

    if (
      req.method === 'GET' &&
      req.url === '/todos'
    ) {
      const { rows } = await pool.query('SELECT id, content, done FROM todos ORDER BY id');

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows));

      logRequest('GET', '/todos', 200, `returned ${rows.length} todos`);
      return;
    }

    if (
      req.method === 'POST' &&
      req.url === '/todos'
    ) {
      const body = await getBody(req);
      const params = new URLSearchParams(body);
      const content = params.get('content');

      if (!content || content.length > 140) {
        const contentLength = content ? content.length : 0;
        const preview = content ? content.slice(0, 60) : '';
        const suffix = content && content.length > 60 ? '...' : '';

        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Invalid todo content');

        logRequest('POST', '/todos', 400, `rejected (length=${contentLength}): "${preview}${suffix}"`);
        return;
      }

      const { rows } = await pool.query(
        'INSERT INTO todos (content) VALUES ($1) RETURNING id, content, done',
        [content]
      );

      publishTodoEvent('todos.created', rows[0]);

      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows[0]));

      logRequest('POST', '/todos', 201, `created todo id=${rows[0].id}`);
      return;
    }

    const todoIdMatch = req.url.match(/^\/todos\/(\d+)$/);

    if (req.method === 'PUT' && todoIdMatch) {
      const id = Number(todoIdMatch[1]);

      if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Invalid todo id');

        logRequest('PUT', req.url, 404, 'invalid todo id');
        return;
      }

      const { rows } = await pool.query(
        'UPDATE todos SET done = TRUE WHERE id = $1 RETURNING id, content, done',
        [id]
      );

      if (rows.length === 0) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Todo not found');

        logRequest('PUT', req.url, 404, `todo id=${id} not found`);
        return;
      }

      publishTodoEvent('todos.updated', rows[0]);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rows[0]));

      logRequest('PUT', req.url, 200, `marked todo id=${id} as done`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');

    logRequest(req.method, req.url, 404);
  } catch (err) {
    console.error(err);
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Database error');

    logRequest(req.method, req.url, 500, err.message);
  }
});

initDb()
  .then(() => initNats())
  .then(() => {
    server.listen(PORT, () => {
      console.log(`Server started in port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });