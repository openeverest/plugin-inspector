# OpenEverest Inspector Plugin

A generic plugin for [OpenEverest](https://github.com/openeverest/openeverest) that adds an
**Inspector** tab to database cluster detail pages, allowing users to:

- See the pods behind an instance as a diagram or a table, grouped by component
  (e.g. engine, configServer, proxy), with status, readiness, restarts and node placement
- See the Services in front of each component: type, cluster and external addresses,
  ports, and which pods are ready endpoints
- Stream or tail container logs
- Describe a pod: containers, conditions and events, similar to `kubectl describe`

Works with any provider that labels its pods with `core.openeverest.io/instance`, as the
provider runtime does. Pods are grouped by the components in the instance's
`status.components`. Until the instance reports any, pods labelled
`app.kubernetes.io/instance` are shown too, except those of Helm releases.

## Install with Helm

Requires OpenEverest 2.0.0-rc.1 or later. Install the plugin into the namespace OpenEverest runs in: `openeverest-system` on fresh installs, `everest-system` on installs migrated from v1.

```bash
helm upgrade plugin-inspector oci://ghcr.io/openeverest/charts/plugin-inspector \
  -n openeverest-system --install
```

To install it in another namespace, add `--set openeverest.namespace=<namespace OpenEverest runs in>` (see [Finding OpenEverest](#finding-openeverest)).

## Uninstall

```bash
helm uninstall plugin-inspector -n openeverest-system
```

## How it works

```text
Browser → GET /v1/clusters/{cluster}/plugins/{name}/api/components?...
         ↓ (host validates session, adds OpenEverest-Delegated-Token)
Backend → GET instance from the OpenEverest API as the user (enforces RBAC)
         ↓
Backend → list/get pods, logs, events, Services and EndpointSlices with its own ServiceAccount
         ↓
Browser ← JSON / log stream
```

The backend calls the OpenEverest API with the delegated user token core's plugin proxy sends in the `OpenEverest-Delegated-Token` header. Core narrows that token to what the Plugin declares in `spec.access.delegated.permissions`, `read instances`, within what the user may do.

A user can only see pods of instances they are allowed to read, and only the
Services whose selector matches those pods. With RBAC on, they also need `use`
on the plugin:

```
p, role:dev, plugins, use, main/plugin-inspector
p, role:dev, instances, read, main/my-namespace/*
```

The backend
reads Kubernetes with its own ServiceAccount, so it only sees the cluster it is
installed in.

## Configuration (`values.yaml`)

| Key | Description | Default |
|-----|-------------|---------|
| `image.repository` | Container image | `ghcr.io/openeverest/plugin-inspector` |
| `image.tag` | Image tag | chart `appVersion` |
| `plugin.enabled` | Enable/disable the plugin | `true` |
| `openeverest.url` | OpenEverest API server URL (in-cluster), `OPENEVEREST_URL` | `""`: `http://openeverest-server.<namespace>.svc:8080` |
| `openeverest.namespace` | Namespace OpenEverest runs in, `OPENEVEREST_NAMESPACE` | `""`: the release's namespace |
| `compatibility.acknowledge.coreVersion` | OpenEverest release to run the plugin on although it isn't [compatible](https://openeverest.io/docs/next/extend/compatibility/) | `""` |

### Finding OpenEverest

The backend finds OpenEverest the way the [OpenEverest extension contract](https://github.com/openeverest/openeverest/blob/main/api/contract/ENVIRONMENT.md#extensions-finding-core) says every extension does: the namespace from `OPENEVEREST_NAMESPACE`, else its own (`POD_NAMESPACE`, which the chart sets from the downward API), and the API server from `OPENEVEREST_URL`, else `http://openeverest-server.<that namespace>.svc:8080`, OpenEverest's default Service. Plugin Hub sets both values when it installs the plugin. Installed by hand beside OpenEverest, the plugin needs neither; elsewhere, set `openeverest.namespace`, and `openeverest.url` too when OpenEverest's Service has another name or port, or serves TLS. The backend exits at startup when it knows no namespace, and logs where it looked when it cannot reach the API. It never reads the variables Kubernetes injects for other Services: the chart turns them off (`enableServiceLinks: false`). The chart accepts other keys under `openeverest:`, which installers may add later.

## Development

Requires Node.js 22+, Go 1.25+, Docker, Helm 3, k3d and Tilt.

```sh
npm install
make test     # backend and frontend tests
make dev-up   # k3d cluster + Tilt dev environment
```

`dev/Tiltfile` installs OpenEverest into `OPENEVEREST_NAMESPACE` and the plugin into `PLUGIN_NAMESPACE` (both `openeverest-system` by default); `OPENEVEREST_URL` overrides the API server URL the backend calls.

`make test-e2e` installs OpenEverest and the plugin on the current `kubectl`
context and checks them with pods in various states. It adds test users and
turns on RBAC, so only run it on a throwaway cluster.

### Moving to a new OpenEverest release

The chart is stamped with the OpenEverest release the plugin is built against: `openeverest.io/contract-version` in `Chart.yaml`, which the chart also writes on the `Plugin`. Update it together with `OPENEVEREST_VERSION` in `test/e2e/run.sh` and `dev/Tiltfile`; the cluster test fails when the stamp doesn't match the OpenEverest it installs. For a patch release, keep the stamp of its minor release.

## License

Apache-2.0
