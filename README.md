# fs-kubernetes

Kubernetes [course](https://courses.mooc.fi/org/uh-cs/courses/devops-with-kubernetes-2026) (University of Helsinki).

Dedicated configuration repository [`mykola-lp/fs-kubernetes-configs`](https://github.com/mykola-lp/fs-kubernetes-configs).

## Prerequisites

**Verify that the required tools are installed:**

```bash
# Check the installed Docker version
docker --version

# Check the installed kubectl client version
kubectl version --client

# Check the installed k3d version
k3d version
```
**Create a local Kubernetes cluster with k3d (2 agent nodes):**
 
```bash
k3d cluster create -a 2
```

## Debugging

Kubernetes heals itself most of the time — if a pod dies, it usually just comes back on its own. But when the configuration or application is broken, I need to inspect the resources and test connectivity from inside the cluster.

**Go-to commands, in order:**

* `kubectl describe <resource>` — shows the current state of a Deployment/Pod. The `Events` section at the bottom is especially useful for configuration and scheduling errors.
* `kubectl logs <pod-name>` — shows the application output and helps determine whether the container itself is working as expected.
* `kubectl delete <resource>` — for resources managed by a Deployment, deleting a Pod forces Kubernetes to create a replacement and can be useful when testing restart/recovery behaviour.

**Examples:**

```bash
# Check a Deployment
kubectl describe deployment log-output-dep

# Check a Pod
kubectl describe pod <pod-name>

# Check container logs
kubectl logs <pod-name>
```

### **Temporary debug Pods**

For network debugging and testing connectivity between Services and Pods, a temporary debug Pod can be more convenient than entering an existing application container.

```bash
# Start a temporary Ubuntu Pod
kubectl run my-debug --image=ubuntu:24.04 -- sleep infinity

# Open a shell inside it
kubectl exec -it my-debug -- sh

# Example request from inside the cluster
curl http://localhost:8081/status; echo

# Remove the debug Pod when finished
kubectl delete pod my-debug
```

Other useful debugging images:

* [`curlimages/curl`](https://hub.docker.com/r/curlimages/curl) — lightweight image focused on `curl`, useful for testing HTTP/HTTPS endpoints.
* [`nicolaka/netshoot`](https://github.com/nicolaka/netshoot) — networking troubleshooting image with tools such as `curl`, `wget`, `dig`, `nslookup`, `nc`, `tcpdump`, and more.
* `busybox` — very small image that is useful for basic shell and networking checks.

For example, with `curlimages/curl`:

```bash
kubectl run curl-debug --rm -it \
  --image=curlimages/curl \
  --restart=Never -- \
  curl http://localhost:8081/status
```

With `netshoot`:

```bash
kubectl run netshoot --rm -it \
  --image=nicolaka/netshoot \
  --restart=Never -- bash
```

With `busybox`:

```bash
kubectl run busybox-debug --rm -it \
  --image=busybox \
  --restart=Never -- \
  wget -qO - http://localhost:8081/status
```

**Visual tools:**

* [Lens](https://k8slens.dev/) — Kubernetes IDE/dashboard for inspecting clusters, Pods, Deployments, Services and logs.
* [Freelens](https://github.com/freelensapp/freelens) — open-source fork of Lens.

**Monitoring**

Four tools, each responsible for one piece, wired together into a single pipeline:

- [Prometheus](https://prometheus.io/)_ — collects and stores *metrics* (numeric time series: CPU, memory, request rates) by pulling them from targets in the cluster.
- [Loki](https://grafana.com/oss/loki/) — stores *logs* (text), the log-equivalent of Prometheus — indexes only metadata, not full text, to stay lightweight.
- [Alloy](https://grafana.com/oss/alloy-opentelemetry-collector/) — the agent that actually reads pod logs off each node's filesystem and pushes them into Loki. Without it, Loki has nothing to store — it doesn't collect anything itself.
- [Grafana](https://grafana.com/oss/grafana/) — the single UI on top of both. Prometheus and Loki have no real dashboard of their own; Grafana connects to both as datasources so metrics and logs can be explored side by side.

```mermaid
%%{init: {"flowchart": {"nodeSpacing": 100, "rankSpacing": 20}}}%%
flowchart LR
    subgraph cluster["Cluster"]
        subgraph collection["Collection"]
            prom["Prometheus<br/>(metrics store)"]
            alloy["Alloy<br/>(log collector)"]
        end

        pods["Your Pods<br/>(applications)"]

        loki["Loki<br/>(log store)"]
        grafana["Grafana<br/>(UI / dashboards)"]

        prom -- "scrapes /metrics endpoint" --> pods
        pods -- "stdout / stderr logs" --> alloy
        alloy -- "push logs" --> loki
        loki -- "logs for Explore" --> grafana
        prom -- "metrics for dashboards" --> grafana
    end

    browser["Your browser"] -- "port-forward 3000:80" --> grafana
```

## Key Concepts

**k8s vs k3s vs k3d**
- `k8s` — just short for "Kubernetes" (not a tool, just a common abbreviation)
- `k3s` — a lightweight Kubernetes distribution (by Rancher), same core concepts, smaller footprint
- `k3d` — a wrapper that runs k3s inside Docker containers, used to get a local Kubernetes cluster running quickly on a dev machine

### General

**Cluster** — a group of machines (nodes) working together as one unit. One or more are server nodes (control-plane, make decisions), the rest are agent nodes (run the actual workloads).

**Pod** — the smallest deployable unit in Kubernetes. Usually runs one container, but can run several that need to share resources (like `writer`/`reader` in 1.10). Pods are disposable — Kubernetes recreates them freely, don't rely on a specific pod surviving.

**Deployment** — describes the desired state for a set of pods (which image, how many replicas, resource limits). The Deployment controller keeps the actual state matching this — restarts crashed pods, handles rolling updates when the image tag changes.

**Service** — a stable network address for a set of pods (pods themselves have changing IPs). Types used so far: `ClusterIP` (internal only), `NodePort` (exposes a port on every node, simple but not production-grade).

**Ingress** — routes external HTTP traffic into the cluster based on path/host, forwarding to the right Service. More flexible than NodePort — one Ingress can route multiple paths (`/`, `/status`, `/pingpong`) to different apps. Handled by an Ingress controller (Traefik, built into k3s).

**Volume** — a way to give a pod/container storage. `emptyDir` = temporary, tied to the pod's lifecycle (gone when pod dies). `PersistentVolume` + `PersistentVolumeClaim` = storage independent of any pod's lifecycle, survives restarts/deletions.

### Storage

**emptyDir** — a shared folder inside a single pod, used to pass files between two containers running together (like `writer`/`reader` in 1.10). It only exists as long as the pod exists — if the pod restarts or gets deleted, the data is gone and starts fresh. Good for temporary sharing, not for anything that needs to survive.

**PersistentVolume (PV) + PersistentVolumeClaim (PVC)** — storage that lives independently of any pod. A PV represents actual disk space (e.g. a folder on a cluster node), a PVC is how a pod "claims" that storage for its own use. Since the data isn't tied to the pod's lifecycle, it survives pod restarts, deletions, and recreations. Use this whenever data actually needs to persist.

### Organizing a cluster

**Namespaces** — split one physical cluster into virtual clusters, one per project/team, so resources (Pods, Services, ConfigMaps) don't collide or get mixed up between unrelated apps (e.g. `exercises` vs `project` in this repo).

**Labels** — key-value pairs attached to almost any resource, used to group and select things (e.g. `app: pingpong`). Unlike namespaces, labels are just metadata — freely added/changed/removed, and it's labels (via `selector`) that actually connect a Service to its Pods, not namespaces.

#### Configuring applications

**Secrets** — like a ConfigMap, but for sensitive values (API keys, passwords, tokens) that shouldn't sit in plain YAML or source code. Same mechanism as ConfigMaps (mounted as env vars or files), but base64-encoded by convention (not encrypted by default — real protection needs something like SOPS or a proper secrets manager on top). Example use case: an API key for an external service (e.g. Pixabay) needed to fetch images, passed to the pod as an env var instead of hardcoded.

### StatefulSets and Jobs

**Job** — runs a pod to completion for a one-off task (e.g. a migration, a single script), then stops — no restart once it exits successfully. Unlike a Deployment, it doesn't keep the pod alive forever, `restartPolicy` is `Never`/`OnFailure` instead of `Always`.

**CronJob** — a Job that runs on a schedule (cron syntax), creating a new Job (and a new pod) on each trigger, rather than one long-running process that tracks time itself. Useful for periodic, short-lived tasks (e.g. a daily backup, an hourly reminder).

**StatefulSet vs Deployment** — Deployment pods are interchangeable and disposable; StatefulSet pods get a stable identity (predictable name, e.g. `postgres-ss-0`) and their own persistent storage via `volumeClaimTemplates`, which survives pod restarts. Used for anything that needs to remember its own data, like a database.

## Cloud

Covered cloud services and managed Kubernetes on [Google Cloud Platform (GCP)](https://cloud.google.com/).

- **GKE** — deployed the Todo Project and configured separate environments for branches.
- **GitHub Actions + Workload Identity Federation** — automated deployments without service account keys.
- **Cloud Storage** — stored PostgreSQL backups.
- **Cloud Logging and Cloud Monitoring** — inspected application logs and resource usage.
- **Cloud SQL vs DIY PostgreSQL** — compared managed database hosting with running PostgreSQL in GKE.

**Other managed Kubernetes providers:** [AWS EKS](https://aws.amazon.com/eks/), [Azure AKS](https://learn.microsoft.com/azure/aks/), [DigitalOcean Kubernetes](https://www.digitalocean.com/products/kubernetes).

Using provider-specific services can lead to vendor lock-in.

**General GitOps Architecture**

```mermaid
%%{init: {"flowchart": {"nodeSpacing": 45, "rankSpacing": 65}}}%%
flowchart LR

    subgraph CODE["1. Code repository"]
        direction TB
        repo["fs-kubernetes"]
        source["Application source code<br/>Todo App / Backend / CronJob / Broadcaster"]
        workflow["GitHub Actions workflow<br/>deploy-project.yaml"]

        repo --> source
        repo --> workflow
    end

    subgraph CI["2. CI — GitHub Actions"]
        direction TB
        trigger["Push to main<br/>or Git tag"]
        build["Build 4 Docker images"]
        publish["Push images with<br/>github.sha tag"]
        update{"Determine environment"}
        staging_update["Update staging overlays"]
        production_update["Update production overlays"]
        commit["Commit and push<br/>configuration changes"]

        trigger --> build
        build --> publish
        publish --> update
        update -->|main| staging_update
        update -->|tag| production_update
        staging_update --> commit
        production_update --> commit
    end

    subgraph REGISTRY["3. Container registry"]
        direction TB
        docker["Docker Hub"]
        images["todo-app<br/>todo-backend<br/>todo-cronjob<br/>broadcaster"]
        docker --> images
    end

    subgraph CONFIG["4. Configuration repository"]
        direction TB
        config_repo["fs-kubernetes-configs"]
        base["base/<br/>Shared Kubernetes manifests"]
        overlays["overlays/<br/>staging-k3d<br/>staging-gke<br/>production-k3d<br/>production-gke"]
        applications["argocd/<br/>Argo CD Applications"]

        config_repo --> base
        config_repo --> overlays
        config_repo --> applications
        overlays --> base
    end

    subgraph RUNTIME["5. Kubernetes — Runtime"]
        direction LR

        subgraph K3D["k3d cluster"]
            direction TB
            argo_k3d["Argo CD"]
            k3d_staging["Namespace: staging"]
            k3d_production["Namespace: production"]

            argo_k3d --> k3d_staging
            argo_k3d --> k3d_production
        end

        subgraph GKE["GKE cluster"]
            direction TB
            argo_gke["Argo CD"]
            gke_staging["Namespace: staging"]
            gke_production["Namespace: production"]

            argo_gke --> gke_staging
            argo_gke --> gke_production
        end
    end

    workflow -->|Workflow execution| trigger
    publish -->|Published images| docker
    commit -->|Git push| config_repo

    images -.->|Image references / SHA tags| overlays

    overlays -->|Git sync: k3d overlays| argo_k3d
    overlays -->|Git sync: GKE overlays| argo_gke

    applications -.->|Application bootstrap| argo_k3d
    applications -.->|Application bootstrap| argo_gke

    classDef repository fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef automation fill:#fef3c7,stroke:#d97706,color:#78350f
    classDef runtime fill:#dcfce7,stroke:#16a34a,color:#14532d

    class repo,config_repo repository
    class workflow,build,publish,update,commit automation
    class argo_k3d,argo_gke,k3d_staging,k3d_production,gke_staging,gke_production runtime
```

**CI/CD**

```mermaid
flowchart TB
    push["Push to GitHub"]

    push --> main{"Branch or tag?"}

    main -->|main branch| staging["Staging deployment"]
    main -->|Git tag| production["Production deployment"]

    subgraph STAGING["Staging"]
        direction TB
        s1["Build Docker images"]
        s2["Push images to Docker Hub"]
        s3["Update staging-k3d"]
        s4["Update staging-gke"]
        s5["Commit changes to config repository"]

        s1 --> s2 --> s3
        s2 --> s4
        s3 --> s5
        s4 --> s5
    end

    subgraph PRODUCTION["Production"]
        direction TB
        p1["Build Docker images"]
        p2["Push images to Docker Hub"]
        p3["Update production-k3d"]
        p4["Update production-gke"]
        p5["Commit changes to config repository"]

        p1 --> p2 --> p3
        p2 --> p4
        p3 --> p5
        p4 --> p5
    end

    staging --> STAGING
    production --> PRODUCTION
```

## Chapter 1.

**DOESN'T** contain an actual coding exercise. It is an introductory chapter meant to familiarize yourself with the course material and rules, followed by a short check where you need to select the correct statements about the course.

## Chapter 2.

### First Deploy

<details>
<summary>1.1. Getting started</summary>

**Exercises can be done with any language and framework you want.**

Create an application that generates a random string on startup, stores this string into memory, and outputs it every 5 seconds with a timestamp. e.g.

```
2020-03-30T12:15:17.705Z: 8523ecb1-c716-4cb6-a044-b9e83bb98e43
2020-03-30T12:15:22.705Z: 8523ecb1-c716-4cb6-a044-b9e83bb98e43
```

Deploy it into your Kubernetes cluster and confirm that it's running with `kubectl logs ...`

You will keep building this application in future exercises. This application will be called **Log output**.

As an answer, give the link to the GitHub release that corresponds to the exercise.

* See [here for more info on their requirements for](https://courses.mooc.fi/org/uh-cs/courses/devops-with-kubernetes/chapter-1) your submission repository.
* For the example submission repository, the link is https://github.com/mluukkai/KubernetesSubmissions/tree/1.1

**Release:** [tag 1.1](https://github.com/mykola-lp/fs-kubernetes/tree/1.1/log_output)

</details>

<details>
<summary>1.2. The project, step 1</summary>

**Let's get started!**
 
Create a web server that outputs "Server started in port NNNN" when it is started and deploy it into your Kubernetes cluster. Please make it so that an environment variable PORT can be used to choose the used port. You may call the server todo app since it will, amongst other things, provide the functionality of a todo application pretty soon.
 
You will not have access to the port when it is running in Kubernetes yet. We will configure the access when we get to networking.

**Release:** [tag 1.2](https://github.com/mykola-lp/fs-kubernetes/tree/1.2/todo_app)
 
</details>

<details>
<summary>1.3. Declarative approach</summary>

In your "Log output" application create a folder for manifests and move your deployment into a declarative file.

Make sure everything still works by restarting and following logs.

**Release:** [tag 1.3](https://github.com/mykola-lp/fs-kubernetes/tree/1.3/log_output)

</details>

<details>
<summary>1.4. The project, step 2</summary>

Create a deployment.yaml for the course project (that you started in Exercise 1.2.)

You won't have access to the port yet but that'll come soon.

**Release:** [tag 1.4](https://github.com/mykola-lp/fs-kubernetes/tree/1.4/todo_app)

</details>

### Introduction to Networking

<details>
<summary>1.5. The project, step 3</summary>

Make the project respond something to a GET request sent to the / url of the project. A simple HTML page is good, or you can deploy something more complex, like a single-page application.

See [here](https://kubernetes.io/docs/tasks/inject-data-application/define-environment-variable-container/) how you can define environment variables for containers.

Use `kubectl port-forward` to confirm that the project is accessible and works in the cluster by using a browser to access the project.

**Release:** [tag 1.5](https://github.com/mykola-lp/fs-kubernetes/tree/1.5/todo_app)

</details>

<details>
<summary>1.6. The project, step 4</summary>

Use a NodePort Service to enable access to the project.

**Release:** [tag 1.6](https://github.com/mykola-lp/fs-kubernetes/tree/1.6/todo_app)

</details>

<details>
<summary>1.7. External access with Ingress</summary>

"Log output" application currently outputs a timestamp and a random string (that it creates on startup) to the logs.

Add an endpoint to request the current status (timestamp and the random string) and an Ingress so that you can access it with a browser.

You can just store the random string to the memory.

**Release:** [tag 1.7](https://github.com/mykola-lp/fs-kubernetes/tree/1.7/log_output)

</details>

<details>
<summary>1.8. The project, step 5</summary>

Switch to using Ingress instead of NodePort to access the project. You can delete the Ingress of the "Log output" application so they don't interfere with this exercise. We'll look more into paths and routing in the next exercise, and at that point, you can configure the project to run with the "Log output" application side by side.

**Release:** [tag 1.8](https://github.com/mykola-lp/fs-kubernetes/tree/1.8/todo_app)

</details>

<details>
<summary>1.9. More services</summary>

Develop a second application that simply responds with "pong 0" to a GET request and increases a counter (the 0) so that you can see how many requests have been sent. The counter should be in memory so it may reset at some point.

Create a new deployment for it and have it share ingress with "Log output" application. Route requests directed '/pingpong' to it.

In future exercises, this second application will be referred to as "ping-pong application". It will be used with "Log output" application.

**Release:** [tag 1.9](https://github.com/mykola-lp/fs-kubernetes/tree/1.9/pingpong)

</details>

### Introduction to Storage

<details>
<summary>1.10. Even more services</summary>

Split the "Log output" application into two different containers within a single pod:

* One generates a random string on startup and writes a line with the random string and timestamp every 5 seconds into a file.
* The other reads that file and provides the content in the HTTP GET endpoint for the user to see

**Release:** [tag 1.10](https://github.com/mykola-lp/fs-kubernetes/tree/1.10/log_output)

</details>

<details>
<summary>1.11. Persisting data</summary>

Let's share data between "Ping-pong" and "Log output" applications using persistent volumes. Create both a PersistentVolume and PersistentVolumeClaim and alter the Deployment to utilize it. As PersistentVolumes are often maintained by cluster administrators rather than developers and those are not application specific you should keep the definition for those separated, perhaps in own folder.

Save the number of requests to the "Ping-pong" application into a file in the volume and output it with the timestamp and the random string when sending a request to our "Log output" application.

**Release:** [tag 1.11](https://github.com/mykola-lp/fs-kubernetes/tree/1.11)

</details>

<details>
<summary>1.12. The project, step 6</summary>

Since the project looks a bit boring right now, let's add a picture!

The goal is to add an hourly image to the project. Get a random picture from Lorem Picsum like `https://picsum.photos/1200` and display it in the project. Find a way to store the image so it stays the same for 10 minutes.

Make sure to cache the image into a persistent volume so that the API isn't needed for new images every time we access the application or the container crashes.

The best way to test what happens when your container shuts down is likely by shutting down the container, so you can add logic for that as well, for testing purposes.

**Release:** [tag 1.12](https://github.com/mykola-lp/fs-kubernetes/tree/1.12/todo_app)

</details>

<details>
<summary>1.13. The project, step 7</summary>

It is time to start adding some real functionality to our project! As promised earlier, the project shall have a todo app functionality. So in this exercise

1. add an input field. The input should not take todos that are over 140 characters long.
2. add a send button. It does not have to send the todo yet.
3. add a list of the existing todos with some hardcoded todos.

**Release:** [tag 1.13](https://github.com/mykola-lp/fs-kubernetes/tree/1.13/todo_app)

</details>

## Chapter 3.

### Networking between pods

<details>
<summary>2.1. Connecting pods</summary>

Connect the Log output application and the Ping pong application with HTTP. So, instead of sharing data via files, use an HTTP GET endpoint in the Ping pong app to respond with the number of pongs for the Log output app. Remove the volume between the two applications for the time being.

The response of the HTTP GET to Log output will stay the same:

```
2026-05-18T12:15:17.705Z: 8523ecb1-c716-4cb6-a044-b9e83bb98e43.
Ping / Pongs: 3
```

**Release:** [tag 2.1](https://github.com/mykola-lp/fs-kubernetes/tree/2.1)

</details>

<details>
<summary>2.2. The project, step 8</summary>

Let us get back to our Project. In the last exercise of the previous Chapter, we added a random pic and a form for creating todos to the app. The next step is to create a new service that takes care of saving the todo items.

This new service, let us call it todo-backend, should have a GET /todos endpoint for fetching the list of todos and a POST /todos endpoint for creating a new todo. The todos can be saved in memory, we'll add a database later.

The role of the service that we made in previous exercises (Todo-app) is to serve the HTML and possibly JavaScript to the browser. Also, the logic for serving random pictures and caching those remains in that service. The new service then takes care of the todo items.

Since todo-app relies on server-side rendering, its role is pretty much the same, it serves the html with rendered todo items that it gets from the new todo-backend service.

After this exercise, you should be able to create new todos using the form, and the created todos should be rendered in the browser.

**NOTE:** if you deleted the cluster and its PVC since completing the previous chapter, you may find that the PVC remains stuck in a Pending state, preventing the pod from starting.

This happens because once a local persistent volume is released, it cannot be rebound automatically. To resolve this, you must delete and recreate the persistent volume so that the PVC can bind to it successfully.

**Release:** [tag 2.2](https://github.com/mykola-lp/fs-kubernetes/tree/2.2/todo-backend)

</details>

### Organizing a cluster

<details>
<summary>2.3. Keep them separated</summary>

Create a namespace called exercises for the applications in the exercises. Move the "Log output" and "Ping-pong" to that namespace and use that in the future for all of the exercises, except the project that shall have a separate namespace. You can follow the course material using the default namespace.

**Release:** [tag 2.3](https://github.com/mykola-lp/fs-kubernetes/tree/2.3)

</details>

<details>
<summary>2.4. The project, step 9</summary>

Create a namespace called project for the project and move everything related to the project to that namespace. Use the new namespace in the future for all the project related exercises.

**Release:** [tag 2.4](https://github.com/mykola-lp/fs-kubernetes/tree/2.4)

</details>

### Configuring applications

<details>
<summary>2.5. Documentation and ConfigMaps</summary>

Use the official Kubernetes documentation for this exercise:

- [ConfigMaps](https://kubernetes.io/docs/concepts/configuration/configmap/)
- [Configure a Pod to Use a ConfigMap](https://kubernetes.io/docs/tasks/configure-pod-container/configure-pod-configmap/)

These resources contain everything you need to complete the exercise.

Create a **ConfigMap** for the **Log output** application. The ConfigMap should define:

- one file: `information.txt`
- one environment variable: `MESSAGE`

The application should:

- mount `information.txt` as a volume;
- set the `MESSAGE` environment variable;
- print the content of both the file and the environment variable in addition to the usual output.

Expected output:

```text
file content: this text is from file
env variable: MESSAGE=hello world
2026-05-18T12:15:17.705Z: 8523ecb1-c716-4cb6-a044-b9e83bb98e43.
Ping / Pongs: 3
```

**Release:** [tag 2.5](https://github.com/mykola-lp/fs-kubernetes/tree/2.5/log_output)

</details>

<details>

<summary>2.6. The project, step 10</summary>

Make sure that your project has no hard coded ports, URLs, or other configurations in the source code. Pass all the configurations to pods as env variables that are defined either in a ConfigMap or in Deployments.

**Release:** [tag 2.6](https://github.com/mykola-lp/fs-kubernetes/tree/2.6/log_output)

</details>

### StatefulSets and Jobs

<details>
<summary>2.7. Stateful applications</summary>

Run a [Postgres database](https://hub.docker.com/_/postgres) as a stateful set (with one replica) and save the Ping-pong application counter into the database.

**Hint:** it might be a good idea to ensure that the database is operational and available for connections before you try connecting it from the Ping-pong app. For that purpose, you might just start a stand-alone pod that runs a Postgres image:

```console
$ kubectl run -it --rm --restart=Never --image postgres psql-for-debugging sh
$ psql postgres://yourpostgresurlhere
psql (16.2 (Debian 16.2-1.pgdg120+2))
Type "help" for help.

postgres=# \d
Did not find any relations.
```

**Release:** [tag 2.7](https://github.com/mykola-lp/fs-kubernetes/tree/2.7/pingpong)

</details>

<details>
<summary>2.8. The project, step 11</summary>

Create a database and save the todos there. Again, the database should be defined as a stateful set with one replica.

Use Secrets and/or ConfigMaps to have the backend access the database.

**Release:** [tag 2.8](https://github.com/mykola-lp/fs-kubernetes/tree/2.8/todo-backend)

</details>

<details>
<summary>2.9. The project, step 12</summary>

Create a CronJob that generates a new todo every hour to remind you to do 'Read <URL>', here <URL> is a Wikipedia article that was decided by the job randomly. It does not have to be a hyperlink, the user can copy-paste the URL from the todo.

[https://en.wikipedia.org/wiki/Special:Random](https://en.wikipedia.org/wiki/Special:Random) responds with a redirect to a random Wikipedia page so you can ask it to provide a random article for you to read.

**TIP:** Check location header

**Release:** [tag 2.9](https://github.com/mykola-lp/fs-kubernetes/tree/2.9/todo_cronjob)

</details>

### Monitoring

<details>
<summary>2.10. The project, step 13</summary>

The project could really use logging.

Add request logging so that you can monitor every todo that is sent to the backend.

Set the limit of 140 characters for todos in the backend as well. Use Postman or curl to test that too long todos are blocked by the backend, and you can see the non-allowed messages in your Grafana.

**Release:** [tag 2.10](https://github.com/mykola-lp/fs-kubernetes/tree/2.10/monitoring)

</details>

## Chapter 4.

### Introduction to Google Kubernetes Engine

<details>
<summary>3.1. Pingpong GKE</summary>

Deploy Ping-pong application into GKE.

In this exercise use a LoadBalancer service to expose the service.

**Release:** [tag 3.1](https://github.com/mykola-lp/fs-kubernetes/tree/3.1/pingpong)

</details>

<details>
<summary>3.2. Back to Ingress</summary>

Deploy the "Log output" and "Ping-pong" applications into GKE and expose it with Ingress.

"Ping-pong" will have to respond from /pingpong path. This may require you to rewrite parts of the code.

Note that Ingress expects a service to give a successful response in the path / even if the service is mapped to some other path!

**Release:** [tag 3.2](https://github.com/mykola-lp/fs-kubernetes/tree/3.2)

</details>

<details>
<summary>3.3. To the Gateway</summary>

Replace the Ingress with Gateway API in the "Log output" and "Ping-pong" applications.

See the [Gateway API HTTP routing guide](https://gateway-api.sigs.k8s.io/guides/user-guides/http-routing/) for more about HTTP routing.

**Release:** [tag 3.3](https://github.com/mykola-lp/fs-kubernetes/tree/3.3/log_out)

</details>

<details>
<summary>3.4. Rewritten routing</summary>

After the previous exercise, your ping-pong app now most likely needs to respond to the URL `/pingpong` to work in the cluster setup.

It would be nice if we were not forced to reflect the cluster-level URL structures in the applications, and instead, the app itself could provide the behavior in the root path `/`. Thanks to the flexibility of the Gateway API, this can be easily done by [route rewriting](https://gateway-api.sigs.k8s.io/guides/http-redirect-rewrite/).

Make this change to your ping-pong app and to the HTTP route!

See the [Gateway API HTTP redirect and rewrite guide](https://gateway-api.sigs.k8s.io/guides/user-guides/http-redirect-rewrite/).

**Release:** [tag 3.4](https://github.com/mykola-lp/fs-kubernetes/tree/3.4/log_out)

</details>

### Deployment Pipeline

<details>
<summary>3.5. The project, step 14</summary>

Configure the Todo Project to use Kustomize and deploy it to Google Kubernetes Engine (GKE).

**Kustomize configuration**

A root-level `kustomization.yaml` combines the resources of the Todo application:

- Todo App (Deployment, Service, ConfigMap, Ingress and PVC).
- Todo Backend (Deployment and Service).
- PostgreSQL (Secret, Service and StatefulSet).
- Todo CronJob (CronJob and ConfigMap).
- Shared `project` Namespace.

The `images` transformer maps the local image references to Docker Hub:

- `572357/todo-app:2.6`
- `572357/todo-backend:2.10`
- `572357/todo-cronjob:2.9`

GKE-specific storage configuration is applied through Kustomize patches. Both the Todo App PVC and PostgreSQL volume claim use the `standard-rwo` StorageClass. The existing k3d-specific manifests remain unchanged.

**Build and publish Docker images**

```bash
docker build -t 572357/todo-app:2.6 ./todo_app
docker push 572357/todo-app:2.6

docker build -t 572357/todo-backend:2.10 ./todo_backend
docker push 572357/todo-backend:2.10

docker build -t 572357/todo-cronjob:2.9 ./todo_cronjob
docker push 572357/todo-cronjob:2.9
```

**Deploy to GKE**

```bash
gcloud config set project dwk-gke-512709

gcloud container clusters get-credentials dwk-cluster \
  --zone=europe-north1-b \
  --project=dwk-gke-512709

# Create the namespace before server-side validation
kubectl apply -f manifests/namespace-project.yaml

# Validate the Kustomize configuration
kubectl apply --dry-run=server -k .

# Deploy the project
kubectl apply -k .
```

**Verify the deployment**

```bash
kubectl get pods,pvc,svc,ingress -n project

kubectl get ingress project-ingress -n project
```

The external IP address is assigned by GKE and can be retrieved from the Ingress resource.

**Results**

- Todo App, Todo Backend and PostgreSQL Pods reached `Running` and `Ready`.
- Both PersistentVolumeClaims reached `Bound`.
- The Todo App was accessible through the external GKE Ingress.
- `GET /` and `GET /image` returned HTTP 200.
- `POST /todos` returned HTTP 302, and the created Todo appeared on the next page request, confirming persistence in PostgreSQL.
- The Todo CronJob successfully created a reminder using a random Wikipedia article.

**Release:** [tag 3.5](https://github.com/mykola-lp/fs-kubernetes/tree/3.5)

</details>

<details>
<summary>3.6. The project, step 15</summary>

Setup automatic deployment for the project as well.

If your pod uses a Persistent Volume Claim access mode [ReadWriteOnce (opens in a new tab)](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes), you may need to consider the deployment [strategy (opens in a new tab)](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy), since the default (RollingUpdate) may cause problems. Read more from the [documentation (opens in a new tab)](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#strategy). The other option is to use an [access mode (opens in a new tab)](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes) that allows many pods to mount the volume.

**Release:** [tag 3.6](https://github.com/mykola-lp/fs-kubernetes/tree/3.6)

</details>

<details>
<summary>3.7. The project, step 16</summary>

Improve the deployment so that each branch creates a separate environment. The `main` branch should still be deployed in the namespace `project`.

**Branch-specific deployment**

The GitHub Actions workflow runs on pushes to all branches. The `main` branch is deployed to the existing `project` namespace. For every other branch, the workflow derives a Kubernetes namespace from a normalized branch-name slug and a 16-character SHA-256 suffix. This keeps namespace names valid and makes collisions between differently named branches highly unlikely.

Before deployment, the workflow creates the target namespace if it does not exist and uses `kustomize edit set namespace` to deploy the root Kustomize resources into that namespace. The Todo App, Todo Backend, PostgreSQL and Todo CronJob are deployed together.

The workflow uses a branch-specific concurrency group and verifies the Todo App and Todo Backend rollouts in the selected namespace.

**GitHub Actions authentication**

Deployments use the `GKE_PROJECT` GitHub Environment and Google Cloud Workload Identity Federation. The identity provider is restricted to this repository and allows its branch refs. No service-account JSON key is used.

**Release:** [tag 3.7](https://github.com/mykola-lp/fs-kubernetes/tree/3.7)

</details>

<details>
<summary>3.8. The project, step 17</summary>

Finally, create a new workflow so that deleting a branch deletes the environment.

**Release:** [tag 3.8](https://github.com/mykola-lp/fs-kubernetes/tree/3.8)

</details>

### GKE features

<details>
<summary>3.9. DBaaS vs DIY</summary>

Do a pros/cons comparison of the solutions in terms of meaningful differences. This includes at least the required work and costs to initialize, as well as the maintenance. Backup methods and their ease of usage should be considered as well.

Write your answer in the README of the project.

For this project, DBaaS means PostgreSQL hosted on Google Cloud SQL. DIY means running PostgreSQL directly in GKE. The current project uses PostgreSQL 16 in a single-replica StatefulSet with a Service, Secret and PersistentVolumeClaim.

| Area | DBaaS — Cloud SQL | DIY — PostgreSQL on GKE |
|---|---|---|
| Initial setup | Create a Cloud SQL instance, select the region, PostgreSQL version, CPU, memory and storage. Create the database and user, configure IAM and networking, then connect the application using the Cloud SQL Auth Proxy or a private IP. | Prepare Kubernetes resources: StatefulSet, Service, Secret, PVC and StorageClass. Configure the database connection in the backend. More Kubernetes configuration is required, but the database stays inside the cluster. |
| Initial and ongoing costs | No database server needs to be deployed or maintained by the team. Billing is based on the selected instance compute, storage, backups and network usage. High availability and replicas increase the cost. The instance continues to incur charges while provisioned. | No separate managed database instance is required. PostgreSQL consumes CPU and memory from GKE nodes and uses persistent disk storage. When GKE already runs the application, the database can share existing cluster capacity. A dedicated cluster or additional nodes increase the total cost. |
| Maintenance | Google manages infrastructure, operating system updates, database maintenance and much of the monitoring and backup infrastructure. The team still manages schemas, users, queries, connection pools, capacity and application-level recovery. | The team is responsible for PostgreSQL upgrades, image and security updates, resource allocation, monitoring, storage expansion, availability, failover and recovery. A single StatefulSet replica does not provide database high availability by itself. |
| Backups and recovery | Cloud SQL supports automated and on-demand backups, configurable retention and point-in-time recovery. Backups can be restored through Google Cloud Console or `gcloud`. Backup storage is billed separately, and retention settings still need to be configured. | Backups must be designed and operated by the team. `pg_dump` can create logical backups, while point-in-time recovery requires base backups and continuous WAL archiving. A scheduled job should store backups outside the cluster, for example in Cloud Storage. Retention, encryption and restore tests are also the team's responsibility. |
| Control and lifecycle | Less control over the underlying infrastructure and supported database configuration, but the database has an independent lifecycle and is not tied to the GKE cluster. | Full control over the PostgreSQL image, configuration, extensions and Kubernetes resources. However, the database and its PVCs are tied to the cluster lifecycle unless backups or storage are maintained independently. |

**Conclusion**

For this learning project, DIY is useful because it demonstrates how StatefulSets, Services and PersistentVolumes work. It can also be cost-effective when the GKE cluster is already needed for other workloads.

For a production application managed by a small team, Cloud SQL is usually the more practical option when reduced operational work, managed backups and availability are worth the additional service cost. The final choice depends on workload size, reliability requirements, available operational skills and budget.

The current DIY PostgreSQL manifests provide persistent storage but do not configure automated database backups. A PVC protects data from Pod replacement; it is not a substitute for an independent backup.

**References**

- [Google Cloud: Database deployment options for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/concepts/database-options)
- [Google Cloud: Cloud SQL for PostgreSQL overview](https://docs.cloud.google.com/sql/docs/postgres/introduction)
- [Google Cloud: Connect GKE to Cloud SQL](https://docs.cloud.google.com/sql/docs/postgres/connect-kubernetes-engine)
- [Google Cloud: Cloud SQL backups](https://docs.cloud.google.com/sql/docs/postgres/backup-recovery/backups)
- [Google Cloud: Cloud SQL pricing](https://cloud.google.com/sql/pricing)
- [PostgreSQL: Backup and Restore](https://www.postgresql.org/docs/16/backup.html)

**Release:** [tag 3.9](https://github.com/mykola-lp/fs-kubernetes/tree/3.9)

</details>

<details>
<summary>3.10. The project, step 18</summary>

In [part 3: StatefulSets and Jobs](https://courses.mooc.fi/org/uh-cs/courses/devops-with-kubernetes-2026/chapter-3/statefulsets-and-jobs) we created a Job that used [`pg_dump`](https://www.postgresql.org/docs/16/app-pgdump.html) to create a database backup, but the backup was not saved anywhere.

Create a CronJob that backs up the Todo database once every 24 hours and saves it to [Google Cloud Storage](https://cloud.google.com/storage?hl=en).

The cloud access Secret can be created from the command line; it does not need to be configured in GitHub Actions.

**Authentication**

The recommended approach is [Workload Identity Federation for GKE](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/workload-identity). Alternatively, create a dedicated service account with the required [Cloud Storage IAM permissions](https://docs.cloud.google.com/storage/docs/access-control/iam), generate a [service account key](https://docs.cloud.google.com/sdk/gcloud/reference/iam/service-accounts/keys/create), and mount it into the CronJob using a Kubernetes Secret.

**Remember:** Do not store the Secret or service account key in GitHub.

![Example of database backups in Google Cloud Storage](assets/gcs-backup-bucket.webp)

**Release:** [tag 3.10](https://github.com/mykola-lp/fs-kubernetes/tree/3.10)

</details>

<details>
<summary>3.11. The project, step 19</summary>

Set sensible CPU and memory requests and limits for the Todo Project workloads. Use `kubectl top pods` to inspect current resource usage and adjust the values based on observed workload behavior.

**Release:** [tag 3.11](https://github.com/mykola-lp/fs-kubernetes/tree/3.11)

</details>

<details>
<summary>3.12. The project, step 20</summary>

GKE includes monitoring systems already so we can just enable the monitoring.

Read the documentation for Kubernetes Engine Monitoring. Find out how to find the application logs for the project in GKE.

Add to your repository a picture of the logs when a new todo is created.

![GKE application log showing successful todo creation](assets/gke-application-logs.png)

**Release:** [tag 3.12](https://github.com/mykola-lp/fs-kubernetes/tree/3.12)

</details>

## Chapter 5.

### Update Strategies and Prometheus

<details>
<summary>4.1. Readines probe</summary>

Create a ReadinessProbe for the Ping-pong application. It should be ready when it has a connection to the database.

And another ReadinessProbe for Log output application. It should be ready when it can receive data from the Ping-pong application.

Test that it works by applying everything but the database statefulset. The output of `kubectl get po` should look like this before the database is available:

```text
NAME                             READY   STATUS    RESTARTS   AGE
logoutput-dep-7f49547cf4-ttj4f   1/2     Running   0          21s
pingpong-dep-9b698d6fb-jdgq9     0/1     Running   0          21s
```

Adding the database should automatically move the READY states to 2/2 and 1/1 for Log output and Ping-pong respectively.

**Release:** [tag 4.1](https://github.com/mykola-lp/fs-kubernetes/tree/4.1)

</details>

<details>
<summary>4.2. The project, step 21</summary>

Create the required probes and endpoint for The Project to ensure that it's working and connected to a database.

Add a button to your app that can be used to "break" the app:

![Example of Break the app button](assets/break-the-app-example.png)

Pressing the button causes the normal operation of the app to stop:

![Example of Sustem fauilure info](assets/system-failure-example.png)

You may implement the feature, e.g., with a boolean variable that controls what the health check should respond with:

```js
let isHealthy = true

// ...

app.get("/healthz", (req, res) => {
  if (!isHealthy) {
    return res.status(500).json({ status: "unhealthy" })
  }

  return res.status(200).json({ status: "ok" })
})
```

Ensure that once you "break" the app, a new pod will be started up soon and the app becomes healthy again.

**Release:** [tag 4.2](https://github.com/mykola-lp/fs-kubernetes/tree/4.2)

</details>

<details>
<summary>4.3. Prometheus</summary>

Ok, we started up Prometheus in [Chapter 3](https://courses.mooc.fi/org/uh-cs/courses/devops-with-kubernetes-2026/chapter-3/monitoring), but we have barely scratched the surface. Let's do a single hands-on query to learn more.

Start now Prometheus with Helm, and use port-forward to access the GUI website.

This time, we will do the port forwarding through the service:

```bash
$ kubectl -n monitoring get svc
NAME                            TYPE        CLUSTER-IP       EXTERNAL-IP   PORT(S)    AGE
grafana                         ClusterIP   34.118.228.120   <none>        80/TCP     159m
prom-kube-state-metrics         ClusterIP   34.118.239.99    <none>        8080/TCP   160m
prom-prometheus-node-exporter   ClusterIP   34.118.236.155   <none>        9100/TCP   160m
prom-prometheus-pushgateway     ClusterIP   34.118.239.144   <none>        9091/TCP   160m
prom-prometheus-server          ClusterIP   34.118.230.12    <none>        80/TCP     160m

$ kubectl port-forward svc/prom-prometheus-server -n monitoring 9090:80
Forwarding from 127.0.0.1:9090 -> 9090
Forwarding from [::1]:9090 -> 9090
Handling connection for 9090
Handling connection for 9090
```

And now accessing http://localhost:9090 will allow us to write queries.

Write a query that shows the number of pods created by StatefulSets in prometheus namespace. For the above setup the Value should be 3 different pods:

![Example of Prometheus with Helm](assets/prometheus-with-helm.png)

Query for "kube_pod_info" should have the required fields to filter through. See [documentation](https://prometheus.io/docs/prometheus/latest/querying/basics/) for help with querying.

**Results:**

![Result of Prometheus with Helm](assets/prometheus-with-helm-result0.png)

![Result of Prometheus with Helm](assets/prometheus-with-helm-result1.png)

**Release:** [tag 4.3](https://github.com/mykola-lp/fs-kubernetes/tree/4.3)

</details>

<details>
<summary>4.4. Your canary</summary>

Create an AnalysisTemplate for the Ping-pong application that monitors the total CPU usage of all containers in the `exercises` namespace. If the CPU usage rate exceeds the configured threshold within 5 minutes, the update must be rolled back.

**Implementation**

Replaced the Ping-pong Deployment with an Argo Rollouts Rollout using the Canary strategy.

The AnalysisTemplate queries Prometheus to calculate the sum of CPU usage rates across all containers in the `exercises` namespace:

```promql
sum(
  rate(
    container_cpu_usage_seconds_total{
      namespace="exercises",
      container!="",
      container!="POD"
    }[5m]
  )
)
```

The analysis configuration uses the following parameters:

| Parameter              |        Value |
| ---------------------- | -----------: |
| CPU usage threshold    | `0.05` cores |
| Prometheus range       |         `5m` |
| Initial delay          |         `1m` |
| Analysis interval      |         `1m` |
| Number of measurements |          `5` |
| Failure limit          |          `0` |
| Canary weight          |        `50%` |

The rollout starts with a 50% Canary step. Before promoting the new version, Argo Rollouts runs the Prometheus analysis. If any measurement exceeds the CPU threshold, the AnalysisRun fails and the rollout is automatically aborted, preserving the previous stable version.

**Results**

**1. Prometheus CPU usage**

The query returned a total CPU usage rate of approximately `0.0152` cores, below the configured threshold of `0.05`.

![Prometheus CPU usage across the exercises namespace](pingpong/docs/4.4-prometheus-cpu.png)

**2. Successful Canary update**

With the threshold set to `0.05`, all five analysis measurements passed. The AnalysisRun completed successfully, allowing the rollout to proceed.

![Successful Canary analysis](pingpong/docs/4.4-canary-success.png)

**3. Automatic rollback**

To verify the rollback mechanism, the CPU threshold was temporarily lowered to `0.001`, below the observed CPU usage.

The Prometheus analysis failed, causing Argo Rollouts to abort the update. The Canary ReplicaSet was scaled down, while the previous stable ReplicaSet remained healthy with both replicas available.

![Failed Canary analysis and automatic rollback](pingpong/docs/4.4-canary-rollback.png)

**Release:** [tag 4.4](https://github.com/mykola-lp/fs-kubernetes/tree/4.4)

</details>

<details>
<summary>4.5. The project, step 22</summary>

Speaking of updating. Our todo application could use "Done" field for todos that are already done. It should be a PUT request to `/todos/<id>`.

After this exercise, your app could look something like this:

![Example of Todo App](assets/the-project-step22-done.png)

**Release:** [tag 4.5](https://github.com/mykola-lp/fs-kubernetes/tree/4.5)

</details>

### Messaging systems

<details>
<summary>4.6. The project, step 23</summary>

Create a new separate service for sending status messages of the todos to some chat service. Let's call the new service "broadcaster".

1. The backend should send a message to NATS on saving or updating todos.
2. The broadcaster should subscribe to NATS messages.
3. The broadcaster should send the message forward to an external service in a format they support.

External service: Discord, Telegram, Slack, or Generic with URL env variable and payload.

The broadcaster should scale without sending message multiple times. Test it can run with 6 replicas without issues. Messages only have to be sent if services are working correctly. Randomly missing message is okay but duplicate is not.

![Discord todo notifications](assets/the-project-step23-discord.gif)

**Release:** [tag 4.6](https://github.com/mykola-lp/fs-kubernetes/tree/4.6)

</details>

### GitOps

<details>
<summary>4.7. Baby steps to GitOps</summary>

Move the Log output application to use GitOps so that when you commit to the repository, the application is automatically updated.

**Implementation**

* Added [`log_output/kustomization.yaml`](log_output/kustomization.yaml) to manage the Log output `ConfigMap`, `Deployment`, `Service`, and container image tags (`572357/log-output-writer`, `572357/log-output-reader`).
* Added [`manifests/argocd-log-output.yaml`](manifests/argocd-log-output.yaml) defining the Argo CD `Application` (`log-output`) targeting `path: log_output` in the `exercises` namespace with automated `prune` and `selfHeal`.
* Added [`.github/workflows/deploy-log-output.yaml`](.github/workflows/deploy-log-output.yaml) to build and push new `log-output-writer` and `log-output-reader` images on `main` changes under `log_output/**`, update image tags with `kustomize edit set image`, and commit [`log_output/kustomization.yaml`](log_output/kustomization.yaml) back to `main`.

**Release:** [tag 4.7](https://github.com/mykola-lp/fs-kubernetes/tree/4.7)

</details>

<details>
<summary>4.8. The project, step 24</summary>

Move the project to use GitOps so that when you commit to the repository, the application is automatically updated. In this exercise, it is enough that the main branch is deployed to cluster.

**Implementation**

* Configured GitHub Actions ([`.github/workflows/deploy-project.yaml`](.github/workflows/deploy-project.yaml)) with `contents: write` permissions to build and push Docker images for `todo-app`, `todo-backend`, `todo-cronjob`, and `broadcaster` tagged with `${{ github.sha }}`, update [`kustomization.yaml`](kustomization.yaml) via `kustomize edit set image`, and commit the updated manifest back to `main`.
* Added an Argo CD `Application` manifest ([`manifests/argocd-application.yaml`](manifests/argocd-application.yaml)) for local `k3d` (`shared-storage` + `local-path`) with automated sync (`prune: true`, `selfHeal: true`).
* Added a parallel Argo CD `Application` manifest for GKE ([`manifests/argocd-application-gke.yaml`](manifests/argocd-application-gke.yaml)) using inline Kustomize patches (`standard-rwo`) alongside the optional `deploy-gke` workflow job.

**Release:** [tag 4.8](https://github.com/mykola-lp/fs-kubernetes/tree/4.8)

</details>

<details>
<summary>4.9. The project, step 25</summary>

Enhance the Project setup as follows

- Create two separate environments, production and staging that are in their own namespaces

- Each commit to the main branch should result in deployment to the staging environment

- Each tagged commit results in deployment to the production environment

- In staging the broadcaster just logs all the messages, it does not forward those to any external service

- In staging database is not backed up

- You may assume that secrets are readily applied outside of the ArgoCD

**Release:** [tag 4.9](https://github.com/mykola-lp/fs-kubernetes/tree/4.9)

</details>

<details>
<summary>4.10. The project, the grande finale</summary>

Finalize the Project setup so that it uses different repositories for the code and configurations.

**Implementation**

* Created dedicated configuration repository: [`mykola-lp/fs-kubernetes-configs`](https://github.com/mykola-lp/fs-kubernetes-configs) with `base/`, environment overlays (`staging-k3d`, `staging-gke`, `production-k3d`, `production-gke`), and Argo CD `Application` manifests (`argocd/`).
* Updated [`.github/workflows/deploy-project.yaml`](.github/workflows/deploy-project.yaml) so CI in the code repository builds/pushes images and commits updated image tags to `mykola-lp/fs-kubernetes-configs` (`staging-*` on `main`, `production-*` on tags).

**Release:** [tag 4.10](https://github.com/mykola-lp/fs-kubernetes/tree/4.10)

</details>

## Chapter 6.

### Custom Resource Definitions

<details>
<summary>5.1. DIY CRD & Controller</summary>

This exercise doesn't rely on previous exercises. You may again choose whichever technologies you want for the implementation.

We need a *DummySite* resource that can be used to create an HTML page from any URL.

1. Create a "DummySite" resource that has a string property called "website_url".
2. Create a controller that receives a created "DummySite" object from the API.
3. Have the controller create all of the resources that are required for the functionality.

Refer to the [Kubernetes API reference](https://kubernetes.io/docs/reference/kubernetes-api/), [API concepts](https://kubernetes.io/docs/reference/using-api/api-concepts/) and [client libraries](https://kubernetes.io/docs/reference/using-api/client-libraries/) for more information on Kubernetes API and client libraries.

You may also take inspiration from the material example apps:

- [JavaScript](https://github.com/kubernetes-hy/material-example/tree/master/app10)
- [Go](https://github.com/kubernetes-hy/material-example/tree/master/app10-go)

Note that the JavaScript app does not quite utilize the features of Kubernetes Client, but it calls the REST API directly. It also uses a rather old version of the Kubernetes JavaScript Client, so you can not use its code much in your app. The documentation of the Kubernetes JavaScript Client is not the best possible, but you will find quite useful stuff from the [examples](https://github.com/kubernetes-client/javascript/tree/main/examples).

Test that creating a DummySite resource with website_url "[https://example.com/](https://example.com/)" creates a copy of the website.

With a more complex website your "copy" does not need to be a complete one. Eg. in [Wikipedia](https://en.wikipedia.org/wiki/Kubernetes) the CSS styles can be broken:

[![Example of a copied page](assets/dummysite.png)

The controller doesn't have to work perfectly in all circumstances. The following workflow should succeed:

1. apply role, account and binding.
2. apply deployment.
3. apply DummySite.

**Release:** [tag 5.1](https://github.com/mykola-lp/fs-kubernetes/tree/5.1)

</details>
