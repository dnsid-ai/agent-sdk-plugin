#!/bin/sh
# Stands in for the dnsid CLI: records each call with the config directory it ran in.
# Like the real CLI in an organization with several agents, revoke needs --domain.
echo "$DNSID_CONFIG_DIR $*" >>"$FAKE_DNSID_LOG"
case "$1" in
  init) [ -n "$FAKE_INIT_FAIL" ] && exit 1; echo '{"domain":"a.sandbox.example","status":"PENDING"}' ;;
  revoke)
    [ -n "$FAKE_REVOKE_FAIL" ] && exit 1
    case " $* " in *" --domain "*) ;; *) echo "multiple agents found" >&2; exit 2 ;; esac ;;
  status) [ -n "$FAKE_STATUS" ] || exit 1; echo "{\"status\":\"$FAKE_STATUS\"}" ;;
esac
exit 0
