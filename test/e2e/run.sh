#!/usr/bin/env bash
# Checks the plugin on a real cluster, through OpenEverest's proxy and RBAC.
# Uses the current kubectl context and needs helm, curl and jq.
#
#   IMAGE_TAG           plugin image tag to install (default: the chart's)
#   OPENEVEREST_VERSION OpenEverest version to install
#   SKIP_INSTALL=1      test the OpenEverest and plugin that are already there
set -euo pipefail
cd "$(dirname "$0")/../.."

OPENEVEREST_VERSION=${OPENEVEREST_VERSION:-2.0.0-rc.1}
SYSTEM=openeverest-system
NS=inspector-e2e
PORT=${PORT:-18081}
URL=http://localhost:$PORT/v1
# Only ever used on the test cluster.
PASSWORD=inspector-e2e
# Both may use the plugin, so it's the plugin that has to refuse the outsider.
POLICY="g, admin, role:admin
p, inspector-viewer, plugins, use, main/plugin-inspector
p, inspector-outsider, plugins, use, main/plugin-inspector
p, inspector-viewer, instances, read, main/$NS/mydb"

if [ -z "${SKIP_INSTALL:-}" ]; then
  helm upgrade --install openeverest oci://ghcr.io/openeverest/charts/openeverest \
    --version "$OPENEVEREST_VERSION" -n $SYSTEM --create-namespace --wait --timeout 10m \
    --set telemetry=false --set plugins.hub.enabled=false
  helm upgrade --install plugin-inspector charts/plugin-inspector -n $SYSTEM --wait --timeout 5m \
    --set image.tag="${IMAGE_TAG:-}"
fi

# A user who may read one instance and a user who may read none.
users=$(kubectl -n $SYSTEM get secret openeverest-accounts -o jsonpath='{.data.users\.yaml}' | base64 -d)
for user in inspector-viewer inspector-outsider; do
  if ! grep -q "^$user:" <<<"$users"; then
    users+=$'\n'"$user: {passwordHash: $PASSWORD, enabled: true, capabilities: [login]}"
  fi
done
jq -n --arg users "$users" '{
    stringData: {"users.yaml": $users},
    metadata: {annotations: {"insecure-password/inspector-viewer": "true", "insecure-password/inspector-outsider": "true"}}
  }' |
  kubectl -n $SYSTEM patch secret openeverest-accounts --patch-file /dev/stdin
jq -n --arg policy "$POLICY" '{data: {enabled: "true", "policy.csv": $policy}}' |
  kubectl -n $SYSTEM patch configmap openeverest-rbac --patch-file /dev/stdin

kubectl create namespace $NS --dry-run=client -o yaml | kubectl apply -f -
kubectl -n $NS apply -f test/e2e/fixture.yaml
kubectl -n $NS wait pod/mydb-ok pod/other-0 --for=condition=Ready --timeout=3m
# What the provider runtime would report.
for instance in mydb other; do
  kubectl -n $NS patch instance $instance --subresource=status --type=merge -p "{\"status\": {\"components\": [
    {\"name\": \"engine\", \"selector\": \"core.openeverest.io/instance=$instance,core.openeverest.io/component=engine\"},
    {\"name\": \"proxy\", \"selector\": \"core.openeverest.io/instance=$instance,core.openeverest.io/component=proxy\"}]}}"
done

kubectl -n $SYSTEM port-forward svc/openeverest-server "$PORT:8080" >/dev/null &
trap 'kill $!' EXIT

token() {
  curl -sf "$URL/auth/token" -H 'Content-Type: application/json' \
    -d "{\"grant_type\": \"password\", \"username\": \"$1\", \"password\": \"$PASSWORD\"}" | jq -r .access_token
}

# api <token> <path> [curl options]
api() {
  curl -s -H "Authorization: Bearer $1" "$URL/clusters/main/plugins/plugin-inspector/api/$2" "${@:3}"
}
status() {
  api "$@" -o /dev/null -w '%{http_code}'
}

# check <description> <expected> <command...>: states take a while to settle, so it retries.
failed=0
check() {
  local actual
  for _ in $(seq 30); do
    actual=$("${@:3}" 2>&1) || true
    if [ "$actual" = "$2" ]; then
      echo "ok    $1"
      return
    fi
    sleep 3
  done
  printf 'FAIL  %s\n  expected: %s\n  actual:   %s\n' "$1" "$2" "$actual"
  failed=1
}

QUERY="namespace=$NS&instance=mydb"
pods() {
  api "$VIEWER" "components?$QUERY" | jq -c "$1"
}
pod() {
  pods ".[] | select(.name == \"$1\") | $2"
}
# Lines a follower gets after the given time, without waiting for new ones.
lines_since() {
  api "$VIEWER" "components/mydb-ok/logs?$QUERY&timestamps=true&tailLines=1000&sinceTime=$1" | awk '{print $2, $3}'
}

check "OpenEverest answers" 200 curl -s -o /dev/null -w '%{http_code}' "http://localhost:$PORT/"
VIEWER='' OUTSIDER=''
for _ in $(seq 30); do
  VIEWER=$(token inspector-viewer) && OUTSIDER=$(token inspector-outsider) && break
  sleep 2
done
if [ -z "$VIEWER" ] || [ -z "$OUTSIDER" ]; then
  echo "FAIL  the test users can't log in"
  exit 1
fi

echo "# Compatibility"
stamp() {
  kubectl get "$1" -o jsonpath='{.metadata.annotations.openeverest\.io/contract-version}'
}
check "the plugin is stamped for this OpenEverest" \
  "$(stamp crd/plugins.extensions.openeverest.io)" stamp plugins.extensions.openeverest.io/plugin-inspector

echo "# Access"
check "someone with access to the instance gets in" 200 status "$VIEWER" "components?$QUERY"
check "someone without is refused its pods" 403 status "$OUTSIDER" "components?$QUERY"
check "someone without is refused its logs" 403 status "$OUTSIDER" "components/mydb-ok/logs?$QUERY"
check "no token, no access" 401 status "" "components?$QUERY"
check "access to one instance doesn't open another" 403 status "$VIEWER" "components?namespace=$NS&instance=other"
check "logs of another instance's pod" 404 status "$VIEWER" "components/other-0/logs?$QUERY"
check "logs of an unrelated chart's pod" 404 status "$VIEWER" "components/chart/logs?$QUERY"

echo "# Pods"
check "finds the instance's pods and no others" \
  '[["engine","mydb-ok"],["engine","mydb-oom"],["proxy","mydb-init"],[null,"mydb-job"]]' \
  pods 'sort_by(.component // "z", .name) | map([.component, .name])'
check "healthy pod" '["Running",true,"1/1"]' pod mydb-ok '[.status, .podReady, .ready]'
check "out of memory" '["OOMKilled",137]' pod mydb-oom '.containers[0].lastTermination | [.reason, .exitCode]'
check "failing init container" '["setup",true,1]' \
  pod mydb-init '.containers[] | select(.init) | [.name, .init, .lastTermination.exitCode]'
check "Service and its ready pod" '["mydb",true]' \
  bash -c "$(declare -f api); URL=$URL; api '$VIEWER' 'services?$QUERY' | jq -c '.[] | [.name, (.pods[] | select(.name == \"mydb-ok\").ready)]'"
check "describe includes events" true \
  bash -c "$(declare -f api); URL=$URL; api '$VIEWER' 'components/mydb-oom/describe?$QUERY' | jq '.events | length > 0'"

echo "# Logs"
check "logs of a failed init container" "no config" \
  api "$VIEWER" "components/mydb-init/logs?$QUERY&container=setup"
check "following streams new lines" "line" \
  bash -c "$(declare -f api); URL=$URL; api '$VIEWER' 'components/mydb-ok/logs?$QUERY&follow=true&tailLines=1' --max-time 5 | sed -n '3s/ .*//p'"
since=$(api "$VIEWER" "components/mydb-ok/logs?$QUERY&timestamps=true&tailLines=3" | head -1)
resumed=$(lines_since "${since%% *}")
check "resuming starts at the last line, not at the beginning" yes \
  bash -c "grep -qx '${since#* }' <<<'$resumed' && ! grep -qx 'line 1' <<<'$resumed' && echo yes"

exit $failed
