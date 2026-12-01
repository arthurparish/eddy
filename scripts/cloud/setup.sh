#!/bin/bash
# Paste into the cloud environment's setup script field. Runs as root before Claude starts and is cached.
# Only machine-level tools belong here; the repository is installed and built at session start.
set -e
command -v ffmpeg >/dev/null || { apt-get update -qq && apt-get install -y -qq ffmpeg; } || echo "ffmpeg not installed; media checks will be unavailable." >&2
