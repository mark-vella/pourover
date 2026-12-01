#!/bin/sh
# A stand-in Docker CLI for DOCKER_BIN, so a test can make Docker hang where no real daemon would. It writes each call to
# $FAKE_DOCKER_LOG, prints the file $FAKE_DOCKER_LIST for `container ls`, keeps the container it made in
# $FAKE_DOCKER_LOG.made, and never answers the step named in $FAKE_DOCKER_HANG: version, ls, create, stop or pull (the
# tests use create and stop). With FAKE_DOCKER_GONE set, every container it is asked to stop or remove is already gone,
# as when another run removed it.
# With FAKE_DOCKER_BUSY set, a leftover it is asked to remove is being removed by another run, which real Docker answers
# so (measured on Docker 29.9.3). With FAKE_DOCKER_NO_IMAGE set, it has no image until one is pulled.
echo "$*" >> "$FAKE_DOCKER_LOG"
made="$FAKE_DOCKER_LOG.made"
hang() { if [ "$FAKE_DOCKER_HANG" = "$1" ]; then exec sleep 3600; fi; }
missing() { echo "Error response from daemon: No such container: $1" >&2; exit 1; }
case "$1 $2" in
  "version "*) hang version; echo 29.0.0 ;;
  "container ls") hang ls; if [ -n "$FAKE_DOCKER_LIST" ]; then cat "$FAKE_DOCKER_LIST"; fi ;;
  "container create") hang create; echo "$3 $4" > "$made"; echo fake-id ;;
  "container start") ;;
  "container inspect")
    if [ ! -e "$made" ]; then missing "$3"; fi
    name=$(cut -d' ' -f2 "$made")
    printf '[{"Id":"fake-id","Name":"/%s","Created":"2026-01-01T00:00:00Z","Image":"sha256:fake",' "$name"
    printf '"State":{"Status":"running","Health":{"Status":"healthy"}},"Config":{"Image":"postgres:18","Labels":{}},'
    printf '"HostConfig":{"NetworkMode":"bridge","PortBindings":{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"15998"}]}},'
    printf '"NetworkSettings":{"Ports":{"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"15998"}]}}}]\n' ;;
  "container stop") hang stop; if [ -n "$FAKE_DOCKER_GONE" ] || [ ! -e "$made" ]; then missing "$3"; fi ;;
  "container rm")
    if [ -n "$FAKE_DOCKER_BUSY" ] && [ "${3#id-}" != "$3" ]; then
      echo "Error response from daemon: removal of container $3 is already in progress" >&2; exit 1
    fi
    if [ -n "$FAKE_DOCKER_GONE" ]; then missing "$3"; fi; rm -f "$made" ;;
  "image pull") hang pull; touch "$FAKE_DOCKER_LOG.pulled" ;;
  "image inspect")
    if [ -n "$FAKE_DOCKER_NO_IMAGE" ] && [ ! -e "$FAKE_DOCKER_LOG.pulled" ]; then
      echo "Error response from daemon: No such image: $3" >&2; exit 1
    fi
    echo '[{"Id":"sha256:fake","Created":"2026-01-01T00:00:00Z","RepoTags":["postgres:18"]}]' ;;
  *) echo "fake docker: unexpected $*" >&2; exit 1 ;;
esac
