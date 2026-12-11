---
name: explain-surprises-not-statements
subject: Comments in application code, doc comments included.
requirement: Keep a comment only when it points out genuinely surprising
  behavior the code can't show, such as a platform or library quirk, a timing
  or ordering constraint, a workaround and its reason, or an invariant that
  isn't visible where it matters. Remove comments that narrate or restate the
  code, label sections, or document ordinary behavior, doc comments included,
  and prefer a precise name or clearer structure. Trim a kept comment to the
  surprising fact.
applicability: Tool directives such as lint and type-check suppressions,
  `/// <reference>` lines and license headers aren't explanatory comments and
  stay. Files copied unchanged from another project keep their comments.
purpose: A comment should carry knowledge a careful reader couldn't recover
  from the code. Narration and routine documentation go stale and bury the few
  comments that matter.
---
