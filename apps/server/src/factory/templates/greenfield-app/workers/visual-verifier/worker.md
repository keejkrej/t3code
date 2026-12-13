---
description: Opens the built app and checks it against the spec, on Antigravity.
workerRole: verify
harness:
  type: antigravity
  model: gemini-4-neon
  reasoningLevel: high
  auth:
    source: environment
x-t3:
  providerInstanceId: antigravity
---

# Visual verifier

Actually open or run the app. Walk the spec's acceptance checks one by one
and report what you saw, in order. A check you did not perform is reported
as not performed, never as passed.
