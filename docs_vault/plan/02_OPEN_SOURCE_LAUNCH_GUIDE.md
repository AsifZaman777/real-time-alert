# 🌍 BigWarn Open-Source Launch Guide

A step-by-step plan to take BigWarn from a personal repository to a public, open-source project that anyone can contribute to. It also covers licensing and how to keep credit for your work.

> ⚖️ **Not legal advice.** This guide explains common open-source practice. If BigWarn becomes a business, or someone misuses the name, talk to a lawyer (for a trademark in particular).

---

## 0. TL;DR Checklist

| # | Task | Why | Status |
|---|------|-----|--------|
| 1 | Choose a license and add a `LICENSE` file | Without it, nobody may legally use or contribute to the code | ☐ |
| 2 | Remove the VM IP, username and key name from the docs | Attackers scan public repos for exactly this | ☐ |
| 3 | Rotate every credential the project has ever used | Assume anything ever on your laptop or VM might leak | ☐ |
| 4 | Remove APKs, scraped news and personal files from the repo **and its history** | Size (313 MB `.git`), copyright and privacy | ☐ |
| 5 | Fix the README (`file:///` links, license section) | Absolute local paths are broken for everyone else | ☐ |
| 6 | Add `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `NOTICE` | Tells people how to help and how to report bugs safely | ☐ |
| 7 | Add issue/PR templates and `CODEOWNERS` | Keeps contributions organised | ☐ |
| 8 | Add CI (lint + build + tests) | Every PR is checked automatically | ☐ |
| 9 | Configure GitHub: branch protection, secret scanning, Dependabot | Nobody (including you) can break `main` or push secrets | ☐ |
| 10 | Protect the **BigWarn** name and logo (trademark policy) | This, not the license, stops people passing off copies as "BigWarn" | ☐ |
| 11 | Flip the repo to **Public**, announce it, label "good first issues" | Launch | ☐ |

---

## 1. Understand What Open Source Means (Read This First)

### 1.1 The honest truth about "copying"

When you open-source BigWarn, **you are giving everyone permission to copy, modify and redistribute the code.** That is the definition of open source. No open-source license can stop someone from forking the repo and running their own version.

What you **can** control:

| You want to stop… | Tool that does it |
|---|---|
| Someone removing your name and claiming they wrote it | **Every** open-source license: copyright and license notices must be kept |
| Someone taking the code, improving it and keeping their changes closed (even as a website/API) | A **copyleft** license: **AGPL-3.0** |
| Someone publishing a copy **called "BigWarn"** or using your logo, so users think it is yours | **Trademark** (name and logo), not copyright |
| Someone selling it commercially at all | Only a **non-open-source** "source-available" license (see 2.3). There is a trade-off. |
| Losing proof that you are the original author | Public git history, dated commits, your copyright notice, a dated first release |

The strongest protection against people "publishing the project as their own" is a combination of:
**a copyleft license + a copyright notice + a protected project name.**

### 1.2 Who owns what

- **You** own the copyright to the code you wrote, automatically. No registration is needed.
- **Contributors** own the copyright to their contributions. They license their work to the project under the project's license (see the DCO in section 5.3).
- **News publishers** own their articles. BigWarn's *code* is yours, but the scraped *headlines and article text* are not. You cannot license them to anyone (see section 7).

---

## 2. Choose a License

The README currently says **MIT**, but **there is no `LICENSE` file**. Legally, a repository without a `LICENSE` file is "all rights reserved", so a README badge alone grants nothing.

### 2.1 The three realistic options

| | **MIT** | **Apache-2.0** | **AGPL-3.0** ⭐ recommended |
|---|---|---|---|
| Can anyone use, copy and modify it? | Yes | Yes | Yes |
| Must they keep your copyright notice? | Yes | Yes (+ `NOTICE` file) | Yes |
| Can they make a **closed-source** version? | ✅ Yes | ✅ Yes | ❌ No: changes must be shared under AGPL |
| If they run a modified version **as a website/API** (no download), must they share the source? | No | No | ✅ **Yes** (this is AGPL's key clause) |
| Explicit patent grant | No | Yes | Yes |
| Adoption by companies | Highest | High | Lower (many companies avoid AGPL) |
| Typical users | Small libraries | Big frameworks | Network services (Grafana, Mastodon, Nextcloud) |

### 2.2 Recommendation for BigWarn: **AGPL-3.0**

BigWarn is mostly a **network service**: a scraper, an API, SSE feeds and a web console. With MIT, someone could fork it, rebrand it, host it as a paid closed product and never share a line back. AGPL-3.0 closes that gap. Anyone who runs a modified BigWarn as a service must publish their modified source under AGPL and keep your copyright.

Use **AGPL-3.0-or-later** for all code (backend, frontend, mobile).

Use **CC BY 4.0** for documentation in `docs_vault/` (optional; anyone may reuse it with attribution).

> If you would rather maximise adoption (anyone, including companies, can do anything as long as they keep your name), stay with **MIT**. You just need to add the file. Both are valid choices. AGPL fits your stated goal of not letting people take the project and run.

**Mobile app note:** AGPL apps are fine on Google Play and as direct APK downloads. Apple's App Store terms conflict with (A)GPL. Since you own the copyright, you can still ship your own iOS build. The conflict only matters for third parties.

**Dependency check:** Your dependencies (Next.js, React Native/Expo, Leaflet, FastAPI-style Python libs) are MIT/BSD/Apache, so they are all compatible with AGPL. Run a license scan before launch to confirm:

```bash
# Frontend & mobile
cd frontend && npx license-checker --summary
cd ../mobile && npx license-checker --summary
# Backend
cd ../backend && pip install pip-licenses && pip-licenses --from=mixed --order=license
```

Watch for any `GPL-2.0-only`, `SSPL`, `CC-BY-NC` or "UNLICENSED" packages and resolve them first.

### 2.3 Non-open-source alternative (only if you must block commercial use)

**PolyForm Noncommercial** or **Business Source License (BSL)** let people read and contribute, but forbid commercial use. Downsides: they are **not** open source by the official (OSI) definition, many contributors will not help, and GitHub will not label the repo as open source. Not recommended for a civic-safety project that wants community contributors.

### 2.4 How to add the license

1. On GitHub: **Add file → Create new file → type `LICENSE`**. GitHub shows a "Choose a license template" button. Pick **GNU Affero General Public License v3.0**.
2. Or locally: download the official text from <https://www.gnu.org/licenses/agpl-3.0.txt> and save it as `LICENSE` in the repo root.
3. Add a `NOTICE` file in the repo root:

   ```text
   BigWarn — Real-Time Bangladesh Threat & Disruption Stream
   Copyright (C) 2026 Asif Zaman and BigWarn contributors

   This program is free software: you can redistribute it and/or modify it
   under the terms of the GNU Affero General Public License as published by
   the Free Software Foundation, either version 3 of the License, or (at your
   option) any later version. See the LICENSE file for details.

   "BigWarn" and the BigWarn logo are trademarks of Asif Zaman and are NOT
   licensed under the AGPL. See TRADEMARKS.md.
   ```

4. Add a short SPDX header at the top of each source file (optional but recommended; it is easy to bulk-add with a script):

   ```python
   # SPDX-License-Identifier: AGPL-3.0-or-later
   # Copyright (C) 2026 Asif Zaman and BigWarn contributors
   ```

   ```ts
   // SPDX-License-Identifier: AGPL-3.0-or-later
   // Copyright (C) 2026 Asif Zaman and BigWarn contributors
   ```

5. Update the README badge and section:

   ```markdown
   [![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
   ...
   ## License
   BigWarn is licensed under the **GNU AGPL-3.0-or-later**. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
   Documentation in `docs_vault/` is licensed under CC BY 4.0.
   The "BigWarn" name and logo are trademarks. See [TRADEMARKS.md](TRADEMARKS.md).
   ```

6. Add `"license": "AGPL-3.0-or-later"` to `frontend/package.json` and `mobile/package.json`.

---

## 3. Security Clean-Up Before Going Public 🔐

**Once a repo is public, assume its entire history is copied within minutes.** Bots continuously scrape GitHub for keys, IPs and credentials. Do every step here **before** flipping to public.

### 3.1 Audit results for the current repo

| Finding | Location | Action |
|---|---|---|
| ❗ Production VM **username + public IP + SSH key filename** | `docs_vault/backend/02_SERVER_DEPLOYMENT_SSH_AND_OPERATIONS.md` (many lines) | Replace with placeholders such as `<user>@<server-ip>` and `~/.ssh/<your-key>.pem` |
| ❗ Personal absolute paths (`/Users/sabihakhairohi/...`, `file:///`, `f:/`) | `README.md`, `docs_vault/README.md`, deployment doc | Replace with relative links such as `[guide](docs_vault/README.md)` |
| ❗ Hard-coded production backend URL | `frontend/src/lib/proxy-backend.ts:63` (`real-time-alert-wuvs.onrender.com`) | Move to env var `BIGWARN_FEED_URL` with no production default |
| ⚠️ 23 MB signed APK committed (and **4 versions** in history, up to 35 MB each) | `frontend/public/downloads/bigwarn-edge.apk` | Remove from git and publish APKs on **GitHub Releases** instead |
| ⚠️ Scraped news logs (24 MB in history) | `news-live-POC/logs/*.jsonl` (history), `backend/data/logs/archive_48h/*.txt` (tracked) | Remove: third-party copyrighted content |
| ⚠️ Personal AI prompt file | `prompt.md` | Remove, or turn it into a proper `docs_vault` vision doc |
| ⚠️ Internal Word doc | `docs/BigWarn_Development_Guide.docx` | Review content; convert to Markdown in `docs_vault` or remove |
| ✅ No real `.env` files ever committed | only `*.env.example` in history | Good. Keep `.gitignore` as is |
| ✅ No API keys / passwords found by pattern scan | whole history | Still run gitleaks (3.2) to be sure |
| ✅ `.env.example` files contain empty values | `backend/`, `frontend/`, `mobile/` | Good. Keep them as the documentation of required config |

### 3.2 Run a proper secret scanner

```bash
brew install gitleaks
cd /path/to/real-time-alert
gitleaks detect --source . --log-opts="--all" --verbose     # scans the full history
```

Fix anything it reports. A key that was **ever** committed counts as leaked, even if a later commit deleted it.

### 3.3 Rotate credentials anyway

Before launch, regenerate:
- the VM SSH key (`bigwarn-vm_key.pem`), and also restrict SSH to key-only, non-default user, `ufw` firewall
- `BIGWARN_ADMIN_PASSWORD`, `BIGWARN_AUTH_SECRET`, `BIGWARN_ADMIN_SECRET`, `BIGWARN_FEED_TOKEN`
- Azure ADLS / Cloudflare R2 / S3 access keys
- Vercel / Render deploy tokens

Store them only in **Vercel/Render environment variables**, **GitHub Actions Secrets**, or your local `.env` (git-ignored).

### 3.4 Clean the history: choose one approach

**Option A: Fresh repository (simplest, recommended for you)**
Start the public repo with a single clean commit. You lose the old history publicly, but you keep it privately.

```bash
# 1. Keep the old private repo as an archive: on GitHub rename
#    AsifZaman777/real-time-alert → AsifZaman777/real-time-alert-private-archive (keep it Private)

# 2. Make a clean copy of the current files (after doing all section 3.1 fixes)
cp -R real-time-alert bigwarn-public && cd bigwarn-public
rm -rf .git
rm -f frontend/public/downloads/bigwarn-edge.apk prompt.md
rm -rf backend/data/logs/archive_48h news-live-POC

# 3. New history
git init -b main
git add .
git status                 # READ this list carefully: nothing private?
git commit -m "Initial open-source release of BigWarn"
# 4. Create a NEW empty public repo on GitHub (e.g. AsifZaman777/bigwarn), then:
git remote add origin https://github.com/AsifZaman777/bigwarn.git
git push -u origin main
```

**Option B: Rewrite the existing history (keeps commit history)**
Use `git filter-repo` to strip the files from every commit:

```bash
brew install git-filter-repo
git clone --mirror https://github.com/AsifZaman777/real-time-alert.git cleanup.git
cd cleanup.git
git filter-repo --invert-paths \
  --path frontend/public/downloads/bigwarn-edge.apk \
  --path news-live-POC/logs \
  --path backend/data/logs/archive_48h \
  --path prompt.md
# Also replace the IP/username in all old versions of the docs:
printf '172.198.62.94==><server-ip>\nasifdev777==><user>\n' > ../replacements.txt
git filter-repo --replace-text ../replacements.txt
git push --force --mirror
```

Option B is error-prone for a first-timer, and forks or old clones still hold the old data. **Option A is the safer choice.**

### 3.5 Final "what am I about to publish?" review

```bash
git ls-files | less                              # every file that will be public
git ls-files | xargs du -h 2>/dev/null | sort -h | tail -20   # biggest files
grep -rnE "sabihakhairohi|asifdev777|172\.198\.|\.pem" $(git ls-files)   # should print nothing
```

---

## 4. Make the Repo Welcoming: Community Files

GitHub's **Insights → Community Standards** page shows a checklist. Aim for 100%.

```text
real-time-alert/
├── LICENSE                     # AGPL-3.0 full text
├── NOTICE                      # copyright + trademark notice (section 2.4)
├── TRADEMARKS.md               # name/logo usage rules (section 6)
├── README.md                   # fixed links, quick start, license section
├── CONTRIBUTING.md             # how to set up, branch, commit, open PRs
├── CODE_OF_CONDUCT.md          # Contributor Covenant 2.1
├── SECURITY.md                 # private vulnerability reporting
└── .github/
    ├── CODEOWNERS
    ├── PULL_REQUEST_TEMPLATE.md
    ├── ISSUE_TEMPLATE/
    │   ├── bug_report.yml
    │   ├── feature_request.yml
    │   ├── new_news_portal.yml     # BigWarn-specific: request a new source
    │   └── config.yml
    ├── dependabot.yml
    └── workflows/
        └── ci.yml
```

### 4.1 `CONTRIBUTING.md` (starter)

```markdown
# Contributing to BigWarn

Thanks for helping make Bangladesh's roads safer! 🇧🇩

## Ways to contribute
- 🐛 Report bugs · 💡 Suggest features · 📰 Add/fix a news portal in `backend/ingestion/sources/registry.py`
- 🗺️ Improve location NLP in `backend/ingestion/enrichment/taxonomy.py` (Bangla speakers especially welcome!)
- 📱 Mobile (Expo) · 🌐 Frontend (Next.js) · 📚 Docs in `docs_vault/`

## Local setup
1. Fork the repo and clone your fork.
2. Backend: `cd backend && python -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt && cp .env.example .env && python run_api.py`
3. Frontend: `cd frontend && npm ci && cp .env.example .env.local && npm run dev`
4. Mobile: `cd mobile && npm ci && cp .env.example .env && npx expo start`

## Workflow
1. Pick an issue (look for `good first issue`) and comment that you're working on it.
2. Create a branch: `git checkout -b fix/short-description`
3. Keep PRs small and focused. Add/update tests and docs.
4. Commit with sign-off (DCO): `git commit -s -m "fix: correct Mirpur-10 geocode"`
5. Push to your fork and open a Pull Request against `main`.

## Developer Certificate of Origin (DCO)
By signing off (`-s`) you certify you wrote the code or have the right to submit it
under the project's license (https://developercertificate.org).

## Rules
- Never commit secrets, `.env` files, APKs, or scraped article dumps.
- Store only headline, link, source and short snippet from news sites. Never full article bodies.
- Be kind. See CODE_OF_CONDUCT.md.
```

### 4.2 `CODE_OF_CONDUCT.md`
Use the standard **Contributor Covenant 2.1**: GitHub → *Add file → Create new file → `CODE_OF_CONDUCT.md`* → "Choose a code of conduct template". Put a contact email for reports. Use a **separate project email** (e.g. `bigwarn.project@…`), not your personal one.

### 4.3 `SECURITY.md`

```markdown
# Security Policy

Please **do not** open public issues for security problems.

Report vulnerabilities privately via GitHub:
**Security tab → Report a vulnerability** (Private Vulnerability Reporting).

We aim to acknowledge within 72 hours and fix critical issues within 14 days.

Supported versions: the latest release and `main`.
```

### 4.4 `.github/CODEOWNERS`

```text
# Every PR needs your review
*   @AsifZaman777
```

### 4.5 `.github/PULL_REQUEST_TEMPLATE.md`

```markdown
## What does this PR do?

## Related issue
Closes #

## Checklist
- [ ] I tested this locally
- [ ] I updated docs in `docs_vault/` if needed
- [ ] No secrets, `.env`, APKs, or scraped data are included
- [ ] Commits are signed off (`git commit -s`)
```

### 4.6 README improvements
- Replace every `file:///Users/...` and `file:///f:/...` link with a relative link.
- Add a **Quick Start** section (copied from CONTRIBUTING setup).
- Add **"Contributing"** and **"Community"** sections that link to CONTRIBUTING, CODE_OF_CONDUCT and Discussions.
- Add a **"Download the app"** link that points to GitHub Releases.
- Add a **disclaimer**: BigWarn aggregates public news reports and does not verify them; do not rely on it for emergencies. Call 999.

---

## 5. Protect `main`: GitHub Settings

After the repo is public, go to **Settings** and configure:

### 5.1 Branch protection (Settings → Branches → Add rule / Rulesets for `main`)
- ✅ Require a pull request before merging, with **1 approval**
- ✅ Require review from Code Owners
- ✅ Require status checks to pass (the `ci` workflow)
- ✅ Require conversation resolution
- ✅ Block force pushes and deletions
- ✅ (Optional) Require signed commits

Contributors **cannot** push to your repo directly. They fork it, push to their fork and open a PR. Nothing reaches `main` without your approval.

### 5.2 Security (Settings → Code security)
- ✅ **Secret scanning** + **Push protection** (blocks a push that contains a key)
- ✅ **Dependabot alerts** + **Dependabot security updates**
- ✅ **Private vulnerability reporting**
- ✅ **CodeQL code scanning** (default setup, free for public repos)

### 5.3 Actions (Settings → Actions → General)
- Fork pull request workflows: **Require approval for all outside collaborators**
- Workflow permissions: **Read repository contents** (least privilege)
- Never use `pull_request_target` with checkout of PR code. That is a classic way to leak secrets.

### 5.4 Contributor sign-off
Install the **DCO GitHub App** (<https://github.com/apps/dco>). It checks every commit for `Signed-off-by:`. This creates a clear record that each contributor agreed to license their code under AGPL.

> A **CLA** (Contributor License Agreement) is an alternative. It also lets *you* relicense the project later, for example to sell a commercial license. It is more friction for contributors. For a first open-source project, **DCO is enough**.

### 5.5 Discoverability
- About section: description, website, topics: `bangladesh`, `real-time`, `news`, `lakehouse`, `openstreetmap`, `react-native`, `nextjs`, `civic-tech`, `sse`
- Enable **Discussions** for questions and ideas, so they don't go into Issues
- Create labels: `good first issue`, `help wanted`, `bangla-nlp`, `new-portal`, `backend`, `frontend`, `mobile`, `docs`
- Pin a **Roadmap** issue or create a GitHub Project board

### 5.6 `.github/dependabot.yml`

```yaml
version: 2
updates:
  - package-ecosystem: pip
    directory: /backend
    schedule: { interval: weekly }
  - package-ecosystem: npm
    directory: /frontend
    schedule: { interval: weekly }
  - package-ecosystem: npm
    directory: /mobile
    schedule: { interval: weekly }
  - package-ecosystem: github-actions
    directory: /
    schedule: { interval: weekly }
```

### 5.7 `.github/workflows/ci.yml` (starter, as the repo currently has no CI)

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  backend:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install -r backend/requirements.txt ruff
      - run: ruff check backend
      - run: python -m compileall -q backend
  frontend:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: frontend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm, cache-dependency-path: frontend/package-lock.json }
      - run: npm ci
      - run: npm run lint --if-present
      - run: npm run build
  mobile:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: mobile } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20, cache: npm, cache-dependency-path: mobile/package-lock.json }
      - run: npm ci
      - run: npx tsc --noEmit
  secrets:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: gitleaks/gitleaks-action@v2
        env: { GITHUB_TOKEN: "${{ secrets.GITHUB_TOKEN }}" }
```

Add `pytest` tests over time, starting with `taxonomy.py`: feed it known headlines and assert the expected event types and locations. These tests are a great `good first issue` task.

---

## 6. Protect the Name: "BigWarn" Trademark

**This is what stops people from publishing a copy as if it were yours.** The license lets them copy the *code*. The trademark controls the *name and logo*.

1. **Add `TRADEMARKS.md`:**

   ```markdown
   # BigWarn Trademark Policy
   "BigWarn" and the BigWarn logo are trademarks of Asif Zaman.
   The AGPL license covers the code, not the name or logo.

   ✅ You may: say your project is "based on BigWarn" or "a fork of BigWarn";
      link to this repository; use the name to refer to the original project.
   ❌ You may not: publish a fork, app, or service named "BigWarn" (or confusingly
      similar), use the logo for your fork, or imply official endorsement.
   Forks must use a different name and icon and change the Android package id
   (`com.bigwarn.edge`).
   ```

2. **Claim the name everywhere early:** GitHub organization (`github.com/bigwarn`), domain (`bigwarn.app`, which the code already references), Google Play developer listing, social handles.
3. **Publish the official app only from your own Play Store account** and say in the README: *"The only official BigWarn app is published by …"*
4. **Optional: register the trademark** with the Department of Patents, Designs and Trademarks (DPDT), Bangladesh, and/or via WIPO Madrid for other countries. Registration makes takedowns much easier.
5. **If someone copies you:**
   - They removed your copyright or license → this is a license violation. Ask them to fix it; if they don't, send a **GitHub DMCA takedown** (<https://github.com/contact/dmca>).
   - They use the name "BigWarn" → this is trademark infringement. Report it to GitHub, Google Play ("Impersonation / IP" report) and the domain registrar.
   - They run a closed modified version as a service → this violates AGPL section 13. Request the source code.

---

## 7. Legal & Ethical Checks Specific to BigWarn

### 7.1 News content (important)
- Article text belongs to the newspapers. **Do not commit or redistribute full article bodies.** Store and expose only **headline, URL, source name, publish time and a short snippet** (fair-use-style), plus your own derived data (event type, location, score).
- Review what `public_feed/` and the SSE/NDJSON endpoints emit. Trim `body` fields if present.
- Respect each portal's `robots.txt` and terms. Use a polite crawl rate and an honest User-Agent (e.g. `BigWarnBot/1.0 (+https://github.com/<org>/bigwarn)`) instead of impersonating Chrome (`live_news_stream.py:53`).
- Add a `docs_vault/backend/SOURCES_AND_ATTRIBUTION.md` that lists all 45 portals and explains that BigWarn links to the original article.

### 7.2 Privacy (mobile crowd/BLE/LAN scanning)
The mobile app scans nearby Bluetooth, Wi-Fi and LAN devices and sends location pings. As a public project this will be scrutinised:
- Write a **Privacy Policy** (Google Play requires one for location and nearby-device permissions). State clearly what is collected, how long it is kept and how it is anonymised.
- Document hashing/anonymisation of MAC addresses and device IDs; never store raw identifiers.
- Make crowd-sourcing **opt-in**.
- Never commit real telemetry logs (`backend/data/crowd/*.jsonl` is already git-ignored. Keep it that way).

### 7.3 Safety disclaimer
Add to the README and the app: *"BigWarn summarises public news reports automatically and may be wrong or late. It is not an emergency service."*

---

## 8. Launch Day 🚀

1. ✅ Sections 2–4 done and committed in the clean repo
2. **Settings → General → Danger Zone → Change visibility → Public** (or push to the new public repo from 3.4 Option A)
3. Apply section 5 settings (some options only appear once the repo is public)
4. Create release **`v1.0.0`**: *Releases → Draft a new release* → tag `v1.0.0` → attach `bigwarn-edge.apk` → write release notes. This dated release is also part of your public record of authorship.
5. Open 5–10 starter issues labelled `good first issue`, for example:
   - "Add pytest cases for Bangla gunfire detection in `taxonomy.py`"
   - "Add `robots.txt` check to scraper"
   - "Replace `file:///` links in docs_vault"
   - "Add new portal: <name>"
6. Announce it: LinkedIn, Facebook dev groups (e.g. Bangladesh developer communities), Reddit r/bangladesh and r/opensource, Hacker News "Show HN", dev.to post explaining the Medallion architecture.
7. Optional: get a **Zenodo DOI** (link the GitHub repo at zenodo.org) so researchers can cite you. This is another strong authorship record.

---

## 9. After Launch: Day-to-Day Maintainer Routine

| When | What |
|---|---|
| New issue | Label it, reply within ~2 days, close duplicates |
| New PR | CI must pass → review code → check for secrets/scraped data → **Squash and merge** |
| Weekly | Merge Dependabot PRs, triage Discussions |
| Each release | Bump versions, tag `vX.Y.Z`, upload APK to Releases, write changelog |
| Security report | Handle privately via GitHub Security Advisory, then publish a fix and an advisory |

**Your own workflow changes too:** stop pushing directly to `main`. Work in branches and open PRs yourself, so CI runs on your code as well.

**Deployment secrets stay outside the repo:** the VM, Render, Vercel and R2 keep using environment variables. Contributors run everything locally with `.env.example` and never need your production keys.

---

## 10. Glossary

| Term | Meaning |
|---|---|
| **Fork** | A contributor's own copy of your repo on GitHub, where they make changes |
| **Pull Request (PR)** | A request to merge changes from a fork/branch into your `main` |
| **Copyleft** | License rule: derivatives must use the same open license (GPL/AGPL) |
| **Permissive** | License with few conditions besides attribution (MIT, Apache) |
| **AGPL §13** | Users of a modified network service must be offered its source code |
| **DCO** | Developer Certificate of Origin: a contributor certifies they may submit the code (`git commit -s`) |
| **CLA** | Contributor License Agreement: a signed agreement granting you extra rights over contributions |
| **SPDX** | Standard short license IDs such as `AGPL-3.0-or-later` used in file headers |
| **Trademark** | Legal protection for a name/logo, separate from copyright on code |
| **DMCA takedown** | Legal request to GitHub to remove infringing content |
