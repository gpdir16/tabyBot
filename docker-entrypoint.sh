#!/bin/sh
set -e
cd /app

if [ ! -e /app/user/.cache/camoufox ] && [ -d /opt/camoufox ]; then
  mkdir -p /app/user/.cache
  ln -sfn /opt/camoufox /app/user/.cache/camoufox
fi

case "$1" in
  start|"")
    exec node codes/index.js
    ;;
  *)
    exec "$@"
    ;;
esac
