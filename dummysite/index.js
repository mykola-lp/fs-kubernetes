import { createHash } from 'node:crypto';
import * as k8s from '@kubernetes/client-node';
import { fetchWebsiteHtml } from './website.js';

const GROUP = 'websites.fs-kubernetes.dev';
const VERSION = 'v1alpha1';
const PLURAL = 'dummysites';
const KIND = 'DummySite';
const NAMESPACE = process.env.NAMESPACE || 'exercises';
const CONTROLLER_LABEL = 'dummysite-controller';

const kubeConfig = new k8s.KubeConfig();
if (process.env.KUBERNETES_SERVICE_HOST) {
  kubeConfig.loadFromCluster();
} else {
  kubeConfig.loadFromDefault();
}

const customApi = kubeConfig.makeApiClient(k8s.CustomObjectsApi);
const coreApi = kubeConfig.makeApiClient(k8s.CoreV1Api);
const appsApi = kubeConfig.makeApiClient(k8s.AppsV1Api);

function log(level, message, details = {}) {
  console.log(JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    message,
    ...details,
  }));
}

function getResourceName(customResourceName) {
  const slug = customResourceName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'site';
  const prefix = 'dummysite-';
  if (prefix.length + slug.length <= 63) return `${prefix}${slug}`;

  const suffix = createHash('sha256').update(customResourceName).digest('hex').slice(0, 8);
  return `${prefix}${slug.slice(0, 63 - prefix.length - suffix.length - 1)}-${suffix}`;
}

function getOwnerReference(dummySite) {
  return {
    apiVersion: `${GROUP}/${VERSION}`,
    kind: KIND,
    name: dummySite.metadata.name,
    uid: dummySite.metadata.uid,
    controller: true,
  };
}

function getCommonMetadata(dummySite, resourceName) {
  return {
    name: resourceName,
    namespace: dummySite.metadata.namespace,
    labels: {
      'app.kubernetes.io/name': 'dummysite',
      'app.kubernetes.io/instance': resourceName,
      'app.kubernetes.io/managed-by': CONTROLLER_LABEL,
    },
    ownerReferences: [getOwnerReference(dummySite)],
  };
}

function getHttpStatus(error) {
  return Number(
    error?.statusCode ??
    error?.status ??
    error?.code ??
    error?.response?.status ??
    error?.body?.code ??
    0,
  );
}

function isNotFound(error) {
  return getHttpStatus(error) === 404;
}

function assertOwnedBy(resource, dummySite, resourceKind) {
  const owner = resource.metadata?.ownerReferences?.find(
    (reference) => reference.uid === dummySite.metadata.uid && reference.kind === KIND,
  );

  if (!owner) {
    throw new Error(
      `${resourceKind} ${resource.metadata?.name} already exists but is not owned by ` +
      `${KIND}/${dummySite.metadata.name}; refusing to overwrite it.`,
    );
  }
}

async function readOrNull(readMethod, name) {
  try {
    return await readMethod({ name, namespace: NAMESPACE });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function ensureConfigMap(dummySite, resourceName, html, finalUrl) {
  const desired = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: {
      ...getCommonMetadata(dummySite, resourceName),
      annotations: {
        'websites.fs-kubernetes.dev/source-url': finalUrl,
      },
    },
    data: {
      'index.html': html,
    },
  };

  const existing = await readOrNull(coreApi.readNamespacedConfigMap.bind(coreApi), resourceName);
  if (!existing) {
    await coreApi.createNamespacedConfigMap({ namespace: NAMESPACE, body: desired });
    return;
  }

  assertOwnedBy(existing, dummySite, 'ConfigMap');
  const unchanged =
    existing.data?.['index.html'] === html &&
    existing.metadata?.annotations?.['websites.fs-kubernetes.dev/source-url'] === finalUrl;
  if (unchanged) return;

  desired.metadata.resourceVersion = existing.metadata.resourceVersion;
  await coreApi.replaceNamespacedConfigMap({ name: resourceName, namespace: NAMESPACE, body: desired });
}

async function ensureDeployment(dummySite, resourceName, checksum) {
  const labels = {
    'app.kubernetes.io/name': 'dummysite',
    'app.kubernetes.io/instance': resourceName,
    'app.kubernetes.io/managed-by': CONTROLLER_LABEL,
  };

  const desired = {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: getCommonMetadata(dummySite, resourceName),
    spec: {
      replicas: 1,
      selector: { matchLabels: labels },
      strategy: { type: 'Recreate' },
      template: {
        metadata: {
          labels,
          annotations: {
            'websites.fs-kubernetes.dev/content-sha256': checksum,
          },
        },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              name: 'nginx',
              image: 'nginx:stable-alpine',
              imagePullPolicy: 'IfNotPresent',
              ports: [{ name: 'http', containerPort: 80, protocol: 'TCP' }],
              readinessProbe: {
                httpGet: { path: '/', port: 'http' },
                initialDelaySeconds: 2,
                periodSeconds: 5,
              },
              resources: {
                requests: { cpu: '25m', memory: '32Mi' },
                limits: { cpu: '200m', memory: '128Mi' },
              },
              volumeMounts: [{ name: 'website-content', mountPath: '/usr/share/nginx/html', readOnly: true }],
            },
          ],
          volumes: [
            {
              name: 'website-content',
              configMap: {
                name: resourceName,
                items: [{ key: 'index.html', path: 'index.html' }],
              },
            },
          ],
        },
      },
    },
  };

  const existing = await readOrNull(appsApi.readNamespacedDeployment.bind(appsApi), resourceName);
  if (!existing) {
    await appsApi.createNamespacedDeployment({ namespace: NAMESPACE, body: desired });
    return;
  }

  assertOwnedBy(existing, dummySite, 'Deployment');
  desired.metadata.resourceVersion = existing.metadata.resourceVersion;
  await appsApi.replaceNamespacedDeployment({ name: resourceName, namespace: NAMESPACE, body: desired });
}

async function ensureService(dummySite, resourceName) {
  const labels = {
    'app.kubernetes.io/name': 'dummysite',
    'app.kubernetes.io/instance': resourceName,
    'app.kubernetes.io/managed-by': CONTROLLER_LABEL,
  };

  const existing = await readOrNull(coreApi.readNamespacedService.bind(coreApi), resourceName);
  if (existing) {
    assertOwnedBy(existing, dummySite, 'Service');
    return;
  }

  const desired = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: getCommonMetadata(dummySite, resourceName),
    spec: {
      type: 'ClusterIP',
      selector: labels,
      ports: [{ name: 'http', port: 80, targetPort: 'http', protocol: 'TCP' }],
    },
  };

  await coreApi.createNamespacedService({ namespace: NAMESPACE, body: desired });
}

async function reconcile(dummySite) {
  const name = dummySite.metadata?.name;
  const namespace = dummySite.metadata?.namespace;
  const sourceUrl = dummySite.spec?.website_url;

  if (!name || namespace !== NAMESPACE || typeof sourceUrl !== 'string') {
    throw new Error(`Expected a ${KIND} with metadata.name, namespace=${NAMESPACE}, and spec.website_url.`);
  }

  const resourceName = getResourceName(name);
  log('info', 'Downloading source website', { dummySite: name, namespace, sourceUrl });

  const { html, finalUrl } = await fetchWebsiteHtml(sourceUrl);
  const checksum = createHash('sha256').update(html).digest('hex');

  await ensureConfigMap(dummySite, resourceName, html, finalUrl);
  await ensureDeployment(dummySite, resourceName, checksum);
  await ensureService(dummySite, resourceName);

  log('info', 'DummySite reconciled', {
    dummySite: name,
    namespace,
    configMap: resourceName,
    deployment: resourceName,
    service: resourceName,
    sourceUrl: finalUrl,
  });
}

const pending = new Map();
const retryTimers = new Map();
const deletedResources = new Set();
const RETRY_DELAY_MS = 30_000;

function enqueueReconcile(dummySite) {
  const key = `${dummySite.metadata?.namespace}/${dummySite.metadata?.name}`;
  if (!dummySite.metadata?.name || !dummySite.metadata?.namespace) return;

  deletedResources.delete(key);
  const retryTimer = retryTimers.get(key);
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimers.delete(key);
  }

  const previous = pending.get(key) || Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(() => reconcile(dummySite))
    .catch((error) => {
      log('error', 'DummySite reconciliation failed; retry scheduled', {
        dummySite: key,
        retryAfterMs: RETRY_DELAY_MS,
        error: error?.stack || error?.message || String(error),
      });

      if (!deletedResources.has(key) && !retryTimers.has(key)) {
        const timer = setTimeout(() => {
          retryTimers.delete(key);
          if (!deletedResources.has(key)) enqueueReconcile(dummySite);
        }, RETRY_DELAY_MS);
        timer.unref?.();
        retryTimers.set(key, timer);
      }
    });

  pending.set(key, current);
  current.finally(() => {
    if (pending.get(key) === current) pending.delete(key);
  });
}

const customResourcePath = `/apis/${GROUP}/${VERSION}/namespaces/${NAMESPACE}/${PLURAL}`;
const informer = k8s.makeInformer(
  kubeConfig,
  customResourcePath,
  () => customApi.listNamespacedCustomObject({
    group: GROUP,
    version: VERSION,
    namespace: NAMESPACE,
    plural: PLURAL,
  }),
);

informer.on('add', (dummySite) => enqueueReconcile(dummySite));
informer.on('update', (dummySite) => enqueueReconcile(dummySite));
informer.on('delete', (dummySite) => {
  const key = `${dummySite.metadata?.namespace}/${dummySite.metadata?.name}`;
  deletedResources.add(key);
  const retryTimer = retryTimers.get(key);
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimers.delete(key);
  }

  log('info', 'DummySite deleted; Kubernetes garbage collector will remove its child resources', {
    dummySite: dummySite.metadata?.name,
    namespace: dummySite.metadata?.namespace,
  });
});
informer.on('error', (error) => {
  log('error', 'DummySite informer error; the client will retry the watch', {
    error: error?.stack || error?.message || String(error),
  });
});
informer.on('connect', () => log('info', 'Watching DummySite resources', { namespace: NAMESPACE }));

await informer.start();

async function shutdown(signal) {
  log('info', 'Stopping DummySite controller', { signal });
  await informer.stop();
  for (const timer of retryTimers.values()) clearTimeout(timer);
  retryTimers.clear();
  await Promise.allSettled(pending.values());
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
