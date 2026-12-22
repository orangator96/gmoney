#!/bin/sh
# This repo started from a single commit. History from before it must never be pushed here: an old checkout
# may still have it. This marker is one commit that every old branch contains. This check runs after a
# push, so it is a backstop: the real guard is not to use old checkouts.
OLD=07c13ffaa873ed5f8d7fc101c028818ce67fd76b
if git merge-base --is-ancestor "$OLD" HEAD 2>/dev/null; then
  echo "::error::This branch contains history from before this repo's first commit. Delete the branch and start from a fresh clone."
  exit 1
fi
