<!--
Thanks for opening a pull request! Please fill in the sections below so
reviewers can land your change quickly.
-->

## Summary

<!-- What does this PR do? Why is it needed? -->

## Type of change

- [ ] feat — new feature
- [ ] fix — bug fix
- [ ] refactor — no behavior change
- [ ] perf — performance improvement
- [ ] docs — documentation only
- [ ] test — tests only
- [ ] chore / build / ci — tooling, infra, dependencies

## Affected scope

<!-- Which apps / libs / scopes are touched? e.g. apps/api, libs/modules/src/users -->

## Checklist

- [ ] Conventional Commits in branch history (`feat:`, `fix:`, `chore:`, …)
- [ ] `pnpm gate` passes locally. For a change in `apps/api/`, `pnpm nx run api:e2e` also passes
- [ ] Updated relevant `.md` files (README, docs/). `nx release` writes `CHANGELOG.md`
- [ ] No `TODO` / `FIXME` left in production code
- [ ] No JWT / refresh-token plumbing reintroduced (auth is Better Auth cookies)
- [ ] Module boundaries respected (context folders never import each other; barrels only)
- [ ] Tests only for the changes that "When to write a test" in `docs/code-standards.md` names

## Screenshots / logs (optional)

<!-- Drop screenshots, curl traces, or log excerpts that help review. -->

## Related issues

<!-- Closes #123, refs #456 -->
