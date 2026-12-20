#!/bin/sh
# Remove the images of old Control Plane releases. Every release leaves two
# tagged images (~500 MB), and `docker image prune` takes only untagged ones,
# so the disk fills. Keeps the newest KEEP releases of each image (the running
# one and three to roll back to). An image a container uses is never removed:
# docker refuses without -f. Anything else on the server is left alone, and a
# removed release can be pulled again from GHCR.
set -eu
KEEP="${KEEP:-4}"
for repo in ghcr.io/bucha11/axor-platform ghcr.io/bucha11/axor-frontend; do
  docker images --format '{{.Tag}}' "$repo" \
    | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -rV | tail -n "+$((KEEP + 1))" \
    | while read -r tag; do
        docker rmi "$repo:$tag" >/dev/null </dev/null || echo "kept $repo:$tag"
      done
done
