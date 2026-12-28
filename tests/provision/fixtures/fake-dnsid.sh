#!/bin/sh
# Stands in for the dnsid CLI: records each call with the config directory it ran in.
echo "$DNSID_CONFIG_DIR $*" >>"$FAKE_DNSID_LOG"
case "$1" in
  init) [ -n "$FAKE_INIT_FAIL" ] && exit 1; echo '{"fqdn":"a.sandbox.example"}' ;;
  revoke) [ -n "$FAKE_REVOKE_FAIL" ] && exit 1 ;;
esac
exit 0
