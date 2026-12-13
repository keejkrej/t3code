---
displayName: GitHub issue labeled factory-ready
triggers:
  - provider: github
    event: issue_labeled
    filter:
      labels:
        in:
          - factory-ready
x-t3:
  desktopStatus: declared-not-connected
  note: >-
    On the desktop runtime this trigger is declared for spec compatibility.
    v1 starts runs from the Factory View composer or a T3 scheduled task.
    Connecting real GitHub label events needs a webhook listener and is a
    documented next step, not a silent gap.
---

Take the labeled GitHub issue as the goal and run it through this factory's
blueprint. Link the resulting spec, change, and verification evidence back to
the issue.
