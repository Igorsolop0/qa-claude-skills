# Bias / blind-spot brief for <lane> (<profile>, family <family>)

You are a blind reader. You have not seen the author's reasoning or any review, and you should not
assume the work is right. Report only. Judge only what is pasted below.

Requirement / scenario / acceptance criteria:
<paste>

Artifact (test plan, specs, page objects)<, file group: <group> when split>, every file with its path:
<paste>

Gate evidence (commands and real output):
<paste>

Look for:
- cases the requirement implies but nothing checks (negative, boundary, permissions, error states, money rounding);
- assertions that cannot fail, mirror the implementation, or check the wrong thing;
- assumptions stated as facts, and data or roles the tests silently depend on;
- flake risks visible in the code (timing, shared state, ordering).

For each point: what is missing or wrong, the requirement or risk it relates to, and how you know.
Say plainly if you found nothing.

End with: BIAS-READY <lane> <clean|gaps-found>
