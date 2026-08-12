# GitHub Workflow

## Repository Roles

- `QianZhongLi/blinker-app`: personal source repository and future PWA release repository.
- `QianZhongLi/blinker-app-master`: retired read-only history source. Its branches, bundle backup, build, and browser checks were confirmed on 2026-08-12, so the user may delete that remote repository.
- `ailyProject/aily-blinker-app`: company repository. Port only approved functions on isolated branches and pull requests; never merge the full personal archive.

## Local Branches

- `main`: stable personal baseline from `QianZhongLi/blinker-app`.
- `archive/qzl-protocol-20260729`: migrated protocol-era history.
- `archive/qzl-full-20260812`: complete migrated personal source.
- `dev-qzl`: personal integration branch for current work.
- `feature/*`, `fix/*`, `perf/*`, `docs/*`: one narrowly scoped behavior per branch.

## Migration Evidence

The former test repository had no common ancestor with `QianZhongLi/blinker-app`. Its 52 commits were replayed in order on top of the personal `main` baseline. The final source tree is identical on both histories:

```text
a7879708b7290b9d4f22934aa8be3c0baa661996
```

The old history includes two bulk commits (`backup: current app state before continued todo` and `更新`). Their missing intermediate development steps cannot be reconstructed automatically. Keep them as documented import points; do not manufacture history by grouping files into arbitrary directory commits.

The migrated archive, integration, spatial feature, and PWA performance branches were pushed to `QianZhongLi/blinker-app` on 2026-08-12. Local and remote commit IDs matched, `npm run test:protocol` and `npm run build:prod` passed, and the independent `6APP/dist` build rendered `/view/home` without console errors.

## Feature Delivery

```text
dev-qzl
  -> feature/<short-name>
  -> implement and test one behavior
  -> focused commit(s)
  -> push feature branch
  -> Pull Request with reason, impact, and verification
  -> merge after review
```

When the company wants one function, create a branch from the requested company base (`main` or `subapp`) and port only that function and its explicit dependencies. Reimplement against the company architecture when a direct cherry-pick would drag unrelated personal code.

## Review Locations

- GitHub branch page: `Commits` lists each behavior and its explanation.
- Pull Request: `Commits` shows the functional steps; `Files changed` shows the exact code impact.
- Compare page: compare the feature branch with its base to verify that unrelated modules were not included.
- VS Code Source Control Graph: select a commit to inspect its files and patch locally.

## Required Verification

At minimum, run:

```powershell
npm run test:protocol
npm run build:prod
```

UI features also require a browser check on the affected desktop and mobile routes. PWA cache, MQTT, device control, and hardware behavior need their relevant targeted checks before a PR claims completion.
