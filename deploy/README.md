# Running Objekt in a container or on Kubernetes

Amplify hosts the real shop (objekt.live and the test site). The container
image and the Helm chart here are an extra way to run it: on a laptop, in CI,
or on any Kubernetes cluster. Without backend settings it runs in **demo
mode**: the catalog comes from the data files, there is no AWS backend
(accounts, orders, reviews and admin say they aren't configured) and Stripe
is off.

## Image

Every push to `develop` and `main` publishes a scanned, signed image:

- `ghcr.io/keffii/storefront:sha-<commit>` (immutable) and `:develop` / `:main`
- signed with cosign (keyless, GitHub OIDC) with a CycloneDX SBOM attestation

Verify a signature:

```sh
cosign verify ghcr.io/keffii/storefront:develop \
  --certificate-identity-regexp '^https://github.com/Keffii/storefront/\.github/workflows/container\.yml@refs/heads/(main|develop)$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

Run it with Docker:

```sh
docker run --rm -p 3000:3000 --read-only --tmpfs /app/.next/cache \
  -e RECEIPT_SECRET="$(openssl rand -hex 24)" ghcr.io/keffii/storefront:develop
curl http://localhost:3000/api/health
```

Or build it yourself from the repository root: `docker build -t objekt:local .`

## Kubernetes with kind and Helm

Needs Docker, [kind](https://kind.sigs.k8s.io/), kubectl and Helm 3.

```sh
kind create cluster --name objekt
docker build -t objekt:local .
kind load docker-image objekt:local --name objekt

helm lint deploy/helm/objekt
helm install objekt deploy/helm/objekt --namespace objekt --create-namespace \
  --set image.repository=objekt --set image.tag=local --wait

kubectl -n objekt port-forward svc/objekt 3000:80
curl http://localhost:3000/api/health
```

Clean up with `kind delete cluster --name objekt`.

CI does the same on every pull request and push (the `helm` job in
`.github/workflows/container.yml`): `helm lint --strict`, install on a kind
cluster, wait for the rollout, then `/`, `/kollektion` and `/api/health`
through a port-forward. Images are only published after that job passes.

## What the chart sets up

| Resource | Notes |
|---|---|
| Deployment | non-root (uid 65532), read-only root filesystem, all capabilities dropped, seccomp `RuntimeDefault`, no service account token; requests 100m/192Mi, limits 1 CPU/512Mi |
| Probes | readiness on `/api/health` (healthy in demo mode, 503 only when a configured database is unreachable); liveness and startup on the TCP port, so a database outage never restarts pods |
| Service | ClusterIP on port 80 |
| ConfigMap | `SITE_URL`, `NOINDEX`, `STOREFRONT_TABLE`, ... (`config:` in values) |
| Secret | created from `secret.values` at install time, or `secret.existingSecret`; `RECEIPT_SECRET` is generated when not given. No real values are in Git |
| Ingress | off by default (`ingress.enabled`) |
| NetworkPolicy | inbound only from the release namespace (plus `networkPolicy.ingressFrom`), outbound only DNS and HTTPS |

To use the real backend instead of demo mode, set `config.STOREFRONT_TABLE`
and give the pod AWS credentials (for example IRSA on EKS), and pass Stripe
test keys through `secret.values` or an existing Secret.
