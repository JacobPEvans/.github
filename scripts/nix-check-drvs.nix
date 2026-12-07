# The current system's flake checks, mapped to their derivation paths.
# Reads the flake at $FLAKE_DIR; evaluate with `nix eval --impure`.
# `checks` is an optional flake output, so a missing output or system yields {}.
builtins.mapAttrs (_: check: check.drvPath) (
  ((builtins.getFlake (builtins.getEnv "FLAKE_DIR")).checks or { }).${builtins.currentSystem} or { }
)
