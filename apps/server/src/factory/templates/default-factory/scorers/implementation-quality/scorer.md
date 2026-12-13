---
name: Implementation Quality
description: Grades whether implementation stations produce focused, verified changes.
stages:
  - implement
labels:
  - value: approve
    score: 1.0
    description: Diff is focused, follows project conventions, and includes passing test output.
  - value: insufficient_evidence
    score: 0.5
    description: Change looks plausible but verification output or edge-case coverage is incomplete.
  - value: block
    score: 0.0
    description: Introduces a correctness problem, skips required checks, or touches out-of-scope files.
passingScore: 0.8
samplingRate: 100
---

# Rubric

Judge the completed `implement` station as a strict maintainer:

1. The diff addresses the stated acceptance criteria without unrelated churn.
2. Test commands were actually run and their real output is present.
3. The change could be merged without follow-up fixes.

Return `approve` only when all three hold. Return `insufficient_evidence`
when the code looks right but proof is missing. Return `block` on
correctness or scope problems. Quote the evidence you used.
