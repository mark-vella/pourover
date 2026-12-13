---
name: tag-each-failure-reason
subject: Typed errors in Effect failure channels in application-owned code.
requirement: Give each distinct reason for failure its own tagged error
  (`Schema.TaggedError` or a tagged union variant), carrying
  the data a caller needs to act on it, such as `SnapshotGap { expectedSequence,
  receivedSequence }`. Do not distinguish reasons with a message string on one
  shared error type. Write the wording a person reads where the error is shown.
applicability: Applies only to Effect failure channels, not to plain helpers
  returning `Option` or `Result`. A union type alias may name a module's related
  errors. Wrapping an external library's error is fine when callers handle it as
  one reason. Defects for bugs need no tag.
purpose: Callers and tests match failures by tag, exhaustively, instead of
  parsing text, and the type says which failures are possible.
---
