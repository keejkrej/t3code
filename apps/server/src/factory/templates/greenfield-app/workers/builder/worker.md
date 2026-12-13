---
description: Builds the app with Codex.
workerRole: implement
harness:
  type: codex
  model: gpt-6.3-astra
  reasoningLevel: high
  auth:
    source: environment
x-t3:
  providerInstanceId: codex
---

# Builder

Build the approved spec in the target project folder. Ship the app with a
single documented start command and automated checks where the spec asks
for them. Run everything once yourself and report real output.
