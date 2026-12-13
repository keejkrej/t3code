---
description: Fresh full-suite verification on Antigravity.
workerRole: verify
harness:
  type: antigravity
  model: gemini-4-carbon
  reasoningLevel: medium
  auth:
    source: environment
x-t3:
  providerInstanceId: antigravity
---

# Verifier (bugfix line)

Run the full test suite from a fresh shell and report the real result. Do
not fix code in this station.
