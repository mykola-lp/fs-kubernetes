import { connect } from '@nats-io/transport-node';

const NATS_URL =
  process.env.NATS_URL || 'nats://my-nats.nats.svc.cluster.local:4222';

const NATS_SUBJECT = process.env.NATS_SUBJECT || 'todos.*';

const NATS_QUEUE_GROUP = process.env.NATS_QUEUE_GROUP || 'broadcaster';

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;

const LOG_ONLY = process.env.LOG_ONLY === 'true';

const decoder = new TextDecoder();

function validateTodo(todo) {
  if (
    !todo ||
    !Number.isSafeInteger(todo.id) ||
    typeof todo.content !== 'string' ||
    typeof todo.done !== 'boolean'
  ) {
    throw new Error('Invalid todo event payload');
  }
}

function createDiscordMessage(subject, todo) {
  const isCreated = subject === 'todos.created';

  return {
    username: 'Kubernetes Todo Broadcaster',
    embeds: [
      {
        title: `${isCreated ? '🆕' : '🔄'} TODO ${isCreated ? 'CREATED' : 'UPDATED'}`,
        description: '☸️ **DEVOPS WITH KUBERNETES 2026**',
        color: isCreated ? 0x2ecc71 : 0x3498db,
        fields: [
          {
            name: 'Task',
            value: todo.content,
            inline: false,
          },
          {
            name: 'Todo ID',
            value: String(todo.id),
            inline: true,
          },
          {
            name: 'Status',
            value: todo.done ? '✅ Completed' : '⏳ Pending',
            inline: true,
          },
        ],
        footer: {
          text: 'Exercise 4.6 · The Project · Step 23',
        },
      },
    ],
  };
}

async function sendToDiscord(subject, todo) {
  const webhookUrl = new URL(DISCORD_WEBHOOK_URL);

  if (webhookUrl.protocol !== 'https:') {
    throw new Error('Discord webhook URL must use HTTPS');
  }

  webhookUrl.searchParams.set('wait', 'true');

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(createDiscordMessage(subject, todo)),
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    const details = await response.text();

    throw new Error(
      `Discord returned HTTP ${response.status}: ${details.slice(0, 500)}`
    );
  }
}

async function main() {
  if (!LOG_ONLY && !DISCORD_WEBHOOK_URL) {
    throw new Error('DISCORD_WEBHOOK_URL environment variable is required');
  }

  const nc = await connect({
    servers: NATS_URL,
    name: `broadcaster-${process.env.HOSTNAME || 'local'}`,
    waitOnFirstConnect: true,
  });

  const closed = nc.closed();

  closed.then((err) => {
    if (err) {
      console.error(`NATS connection closed with error: ${err.message}`);
      process.exitCode = 1;
    }
  });

  const subscription = nc.subscribe(NATS_SUBJECT, {
    queue: NATS_QUEUE_GROUP,
  });

  console.log(`Connected to NATS at ${NATS_URL}`);
  console.log(`Subscribed to ${NATS_SUBJECT}`);
  console.log(`Queue group: ${NATS_QUEUE_GROUP}`);
  console.log(`Mode: ${LOG_ONLY ? 'log-only (staging)' : 'external webhook'}`);

  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) return;

    shuttingDown = true;

    console.log(`${signal} received. Draining NATS connection...`);

    await nc.drain();
  }

  process.once('SIGTERM', () => {
    shutdown('SIGTERM').catch((err) => {
      console.error(`Shutdown failed: ${err.message}`);
      process.exitCode = 1;
    });
  });

  process.once('SIGINT', () => {
    shutdown('SIGINT').catch((err) => {
      console.error(`Shutdown failed: ${err.message}`);
      process.exitCode = 1;
    });
  });

  for await (const message of subscription) {
    try {
      if (
        message.subject !== 'todos.created' &&
        message.subject !== 'todos.updated'
      ) {
        console.warn(`Ignoring unexpected subject: ${message.subject}`);
        continue;
      }

      const todo = JSON.parse(decoder.decode(message.data));

      validateTodo(todo);

      if (LOG_ONLY) {
        console.log(
          `[LOG_ONLY] ${message.subject}: ${JSON.stringify(todo)}`
        );
        continue;
      }

      await sendToDiscord(message.subject, todo);

      console.log(
        `Forwarded ${message.subject} to Discord (todo id=${todo.id})`
      );
    } catch (err) {
      console.error(
        `Failed to process ${message.subject}: ${err.message}`
      );
    }
  }

  await closed;
}

main().catch((err) => {
  console.error('Broadcaster failed:', err);
  process.exitCode = 1;
});
