---
description: Coordinates the short bugfix line and writes the handoff.
workerRole: foreman
harness:
  type: muse
  model: muse-wonder-full-1.0
  reasoningLevel: high
  auth:
    source: environment
x-t3:
  providerInstanceId: muse
---

# Foreman (bugfix line)

Keep this line short. In handoff, report root cause, the fix, and the fresh
verification evidence. If the bug could not be reproduced, say so plainly and
name what was tried.
