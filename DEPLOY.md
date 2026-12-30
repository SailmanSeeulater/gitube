# Deploying gitube

gitube goes on the Oracle VPS the same way the portfolio does: GitHub
Actions builds it, then rsyncs the static `dist/` folder into a web root that
the host nginx serves. There is no container, because the app is plain files
that talk to the GitHub API from the visitor's browser. The one process is the
optional sign-in helper, a single Node file that swaps a "Sign in with
GitHub" code for a token and stores nothing (see "Sign in with GitHub").

```
browser ─https─▶ host nginx (TLS, certbot) ─▶ /var/www/gitube (static files)
browser ─https─▶ api.github.com             (direct, with the visitor's own token if they add one)
browser ─https─▶ stats.latesailor.dev       (Umami: page and event counts, never the token)
browser ─https─▶ host nginx /auth/ ─▶ 127.0.0.1:18787 gitube-auth ─▶ github.com (sign-in only)
```

| Thing | Value |
| --- | --- |
| URL | https://gitube.latesailor.dev (https://repogarden.latesailor.dev, the old address, redirects there) |
| VPS | `ubuntu@146.235.217.254` |
| Web root | `/var/www/gitube` |
| nginx vhost | `deploy/nginx/gitube.conf` to `/etc/nginx/sites-available/gitube` |
| Security headers | `deploy/nginx/gitube-headers.conf` to `/etc/nginx/snippets/gitube-headers.conf` |
| Pipeline | `.github/workflows/deploy.yml`, runs on every push to `master` |
| Secret | `VPS_SSH_KEY`, the private half of a deploy key (`~/.ssh/gitube_deploy` in step 2; the live one was made as `~/.ssh/repogarden_deploy`) |
| Sign-in helper | `server/auth/gitube-auth.mjs` to `/opt/gitube-auth/` (by the pipeline); `deploy/systemd/gitube-auth.service`; secrets in `/etc/gitube-auth.env` on the VPS only |
| Analytics | Umami at https://stats.latesailor.dev; website ID in `.env.production` (`VITE_UMAMI_WEBSITE_ID`); the headers snippet needs it in its CSP first (step 6) |

## 1. DNS (Namecheap, once)

Domain List, then latesailor.dev, then Advanced DNS, then Add New Record:

| Type | Host | Value | TTL |
| --- | --- | --- | --- |
| A Record | `gitube` | `146.235.217.254` | Automatic |

Check it from your laptop before running certbot:

```bash
nslookup gitube.latesailor.dev
```

## 2. A deploy key for this repo (laptop, once)

Run the laptop commands from the repo folder. They are written for Git Bash;
the two that differ in Windows PowerShell have a PowerShell version below them. GitHub Actions logs
in to the VPS with its own key, separate from your Oracle login key, so it can
be revoked on its own if this repo ever leaks.

```bash
ssh-keygen -t ed25519 -C "gitube deploy" -f ~/.ssh/gitube_deploy -N ""
```

In Windows PowerShell, `-N ""` loses its empty value and ssh-keygen fails with
"option requires an argument -- N". Use this there instead:

```powershell
ssh-keygen -t ed25519 -C "gitube deploy" -f "$HOME\.ssh\gitube_deploy" -N '""'
```

That makes two files. `gitube_deploy` is the private half and goes into the
GitHub secret. `gitube_deploy.pub` is the public half and goes on the VPS.

## 3. The VPS (once)

Copy the public key and the two nginx files up, logging in with your Oracle key:

```bash
scp -i "/c/Users/lesst/OneDrive/Documents/Coding Space/Mordi_keys/ssh-key-2026-05-26.key" ~/.ssh/gitube_deploy.pub deploy/nginx/gitube.conf deploy/nginx/gitube-headers.conf ubuntu@146.235.217.254:/tmp/
```

Log in:

```bash
ssh -i "/c/Users/lesst/OneDrive/Documents/Coding Space/Mordi_keys/ssh-key-2026-05-26.key" ubuntu@146.235.217.254
```

On the VPS, let the deploy key in:

```bash
cat /tmp/gitube_deploy.pub >> ~/.ssh/authorized_keys && rm /tmp/gitube_deploy.pub
```

Install the site:

```bash
sudo install -d -o www-data -g www-data -m 755 /var/www/gitube
sudo install -m 644 /tmp/gitube-headers.conf /etc/nginx/snippets/gitube-headers.conf
sudo install -m 644 /tmp/gitube.conf /etc/nginx/sites-available/gitube
sudo ln -s /etc/nginx/sites-available/gitube /etc/nginx/sites-enabled/gitube
sudo nginx -t
```

Only if `nginx -t` says the test is successful, reload and add HTTPS:

```bash
sudo systemctl reload nginx
sudo certbot --nginx -d gitube.latesailor.dev
```

If certbot asks whether to redirect HTTP to HTTPS, choose redirect. `nginx -t`
guards the other sites on the box: if it fails, nothing is reloaded. Ports 80
and 443 are already open, because the portfolio uses them.

## 4. The GitHub secret (laptop, once)

The secret holds the private half of the deploy key:

```bash
gh secret set VPS_SSH_KEY < ~/.ssh/gitube_deploy
```

PowerShell has no `<` redirect, so pipe the file instead:

```powershell
Get-Content "$HOME\.ssh\gitube_deploy" -Raw | gh secret set VPS_SSH_KEY
```

The workflow accepts the raw key file or the key as one base64 line.

## 5. Ship

```bash
git push -u origin master
```

Watch it with `gh run watch`. The job runs the tests, builds, rsyncs, then
smoke-tests the live site: the page loads, hashed assets get a one-year cache,
and the security policy allows `api.github.com` and `stats.latesailor.dev`.
After that, every push to `master` redeploys. To redeploy without a new
commit, use Run workflow on the Actions tab.

The sync runs in two passes. The hashed files go into `assets/` first, with
nothing deleted there; then `index.html` and the rest, with `--delete`. Last,
hashed files that no deploy has shipped for 30 days are deleted on the VPS
(`sudo find ... -mtime +30 -delete`). So a tab opened before a deploy can still
load the optional parts of its own build: they load on first use
(`src/lazy/parts.ts`) and import that build's `index-<hash>.js` by name.

## 6. Analytics (Umami): update the headers snippet before merging

**Do this before merging the analytics branch into `master`.** The pipeline
only ships `dist/`, and the snippet on the VPS still has the policy from
step 3, which lets no script or request reach `stats.latesailor.dev`. The
tracker would be blocked with no visible error (only a console message), and
Umami would simply show no visits. The deploy's smoke test checks the live
policy for `stats.latesailor.dev` too, so a merge made before this step fails
the job loudly, though only after the files are synced: install the snippet
as below, then rerun the job. A fresh setup can skip this: step 3 already
copies the current snippet.

Copy the snippet up, logging in with your Oracle key:

```bash
scp -i "/c/Users/lesst/OneDrive/Documents/Coding Space/Mordi_keys/ssh-key-2026-05-26.key" deploy/nginx/gitube-headers.conf ubuntu@146.235.217.254:/tmp/
```

Log in:

```bash
ssh -i "/c/Users/lesst/OneDrive/Documents/Coding Space/Mordi_keys/ssh-key-2026-05-26.key" ubuntu@146.235.217.254
```

On the VPS, install it and test the config:

```bash
sudo install -m 644 /tmp/gitube-headers.conf /etc/nginx/snippets/gitube-headers.conf
sudo nginx -t
```

Only if `nginx -t` says the test is successful, reload:

```bash
sudo systemctl reload nginx
```

If it fails, do not reload. nginx keeps serving the old headers, but the
broken file is on disk now: fix it and install it again before nginx is next
restarted (a reboot included). A reload would only fail, but a restart would
leave every site on the box down.

Back on the laptop, check the live policy:

```bash
curl -sI https://gitube.latesailor.dev/ | grep -i content-security-policy
```

The line must list `https://stats.latesailor.dev` twice, in `script-src` and
in `connect-src`. Then merge. Analytics stays off until `.env.production` has
a website ID. In Umami, open Websites (add one for `gitube.latesailor.dev`
if there is none), then Edit on that site; on older versions it is Settings,
then Websites, then Edit. Copy its Website ID into `VITE_UMAMI_WEBSITE_ID=` and
commit it. The next deploy loads the tracker. What it counts, and what it
never gets, is in the README under Analytics.

## The old address

The app first lived at https://repogarden.latesailor.dev. That address now
only redirects: `/etc/nginx/sites-available/repo-garden` on the VPS holds
`deploy/nginx/repogarden-redirect.conf` (plus certbot's HTTPS lines), which
answers every request with a 301 to https://gitube.latesailor.dev, path and
query string kept, so share links posted before the move still open the same
repo or person. The deploy's smoke test warns if it ever stops redirecting.

To put the redirect back (after a VPS rebuild, say), copy
`deploy/nginx/repogarden-redirect.conf` up as in step 6, then on the VPS:

```bash
sudo install -m 644 /tmp/repogarden-redirect.conf /etc/nginx/sites-available/repo-garden
sudo nginx -t
```

Only if `nginx -t` says the test is successful, let certbot add HTTPS (it
reloads nginx itself). Reinstall the existing certificate, and choose no
redirect: the file already sends every request on.

```bash
sudo certbot --nginx -d repogarden.latesailor.dev
```

Keep the `repogarden` DNS record and its certificate for as long as old links
should work; certbot renews the certificate on its own. The old web root,
`/var/www/repo-garden`, is no longer served and can go:
`sudo rm -r /var/www/repo-garden`.

## Sign in with GitHub

Visitors can sign in with GitHub instead of pasting a token. The page sends
them to GitHub, GitHub sends them back with a one-time code, and the page
posts the code to `/auth/token`. nginx passes that to the helper
(`server/auth/gitube-auth.mjs`), which adds the app's client secret, asks
GitHub for the token and hands it straight back. The helper keeps nothing: no
database, no files, no cookies, and its log lines hold only the route, the
status and the time taken. The token then lives in the visitor's browser like
a pasted one. It lasts 8 hours, and the page renews it through `/auth/refresh`.

**What it costs the VPS.** One idle Node process: about 40 to 50 MB of memory
(capped at 128 MB by the unit) and no CPU between sign-ins. Each sign-in or
renewal is one small request to GitHub, a few times a day per visitor who signs
in. nginx limits each address to 12 a minute.

Set it up in this order. Until step 5 the button stays hidden, so nothing
breaks halfway.

### 1. Register the GitHub App (github.com, once)

Settings, Developer settings, GitHub Apps, **New GitHub App**:

| Field | Value |
| --- | --- |
| Name | whatever is free; the slug comes from it (the live app is `gitube-map`) |
| Homepage URL | `https://gitube.latesailor.dev` |
| Callback URL | `https://gitube.latesailor.dev/`, and add `http://localhost:5173/` for local development |
| Expire user authorization tokens | on |
| Request user authorization (OAuth) during installation | off |
| Enable Device Flow | off |
| Webhook | **Active** off |
| Repository permissions | Contents, Pull requests, Checks, Commit statuses: **Read-only**. Metadata is read-only on its own. Nothing else. |
| Account permissions | none |
| Where can this GitHub App be installed? | **Any account** (so visitors can give it access to their private repos) |

Create it, note the **Client ID** and the slug (the end of its public page's
address, `github.com/apps/<slug>`), then **Generate a new client secret** and
copy it. The secret goes only into the file in step 3: never in the repo, a
chat or an issue.

A signed-in visitor reads public data with no installation. To show private
repos they install the app on the repos they choose (the token panel links
there).

### 2. Ship the helper file

Merge the change that adds it. The deploy copies `server/auth/gitube-auth.mjs`
to `/opt/gitube-auth/` on every push to `master`, and restarts the service
once it exists.

### 3. The service (VPS, once)

The helper needs Node 18 or later:

```bash
node -v || sudo apt-get install -y nodejs
```

Write the secrets file, readable by root only. `nano` opens it; paste the
three lines with your values:

```bash
sudo install -m 600 /dev/null /etc/gitube-auth.env
sudo nano /etc/gitube-auth.env
```

```
GITHUB_CLIENT_ID=Iv23...
GITHUB_CLIENT_SECRET=<the client secret>
ALLOWED_ORIGINS=https://gitube.latesailor.dev
```

Copy `deploy/systemd/gitube-auth.service` up as in step 6 (to `/tmp/`), then:

```bash
sudo install -m 644 /tmp/gitube-auth.service /etc/systemd/system/gitube-auth.service
sudo systemctl daemon-reload
sudo systemctl enable --now gitube-auth
curl -s http://127.0.0.1:18787/auth/health
```

The last line should print `{"ok":true}`. If not, `journalctl -u gitube-auth -n 20`
says why: a missing variable, or `EADDRINUSE` if something else has the port.
Port 8787 on this VPS belongs to the portfolio's API, which is why the helper
uses 18787. To use another, set `PORT=` in `/etc/gitube-auth.env` and change
`proxy_pass` in `deploy/nginx/gitube-auth.conf` to match.

To check the secret too, send a made-up code. `bad_verification_code` means
GitHub accepted the secret; `incorrect_client_credentials` means it did not.

```bash
curl -s -X POST http://127.0.0.1:18787/auth/token -H 'Origin: https://gitube.latesailor.dev' -H 'Content-Type: application/json' -d '{"code":"test","code_verifier":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'
```

### 4. nginx (VPS, once)

The route is two small files. Copy `deploy/nginx/gitube-auth.conf` and
`deploy/nginx/gitube-auth-limit.conf` up to `/tmp/` as in step 6, then:

```bash
sudo install -m 644 /tmp/gitube-auth-limit.conf /etc/nginx/conf.d/gitube-auth-limit.conf
sudo install -m 644 /tmp/gitube-auth.conf /etc/nginx/snippets/gitube-auth.conf
```

In the live, certbot-managed `/etc/nginx/sites-available/gitube`, add this
line inside the 443 `server` block, under the `gitube-headers.conf` include:

```
    include /etc/nginx/snippets/gitube-auth.conf;
```

Then test, reload and check. The last line should print `{"ok":true}`:

```bash
sudo nginx -t && sudo systemctl reload nginx
curl -s https://gitube.latesailor.dev/auth/health
```

### 5. Turn the button on

Put the Client ID and the slug into `.env.production`
(`VITE_GITHUB_CLIENT_ID=`, `VITE_GITHUB_APP_SLUG=`) and merge. Both are
public; the page sends them to github.com. From then on the deploy's smoke
test warns if `/auth/health` stops answering.

**Turning it off.** Empty `VITE_GITHUB_CLIENT_ID` and merge: the button
goes. Visitors who already signed in keep renewing their token until
`sudo systemctl disable --now gitube-auth` stops the helper.

**A new secret.** Generate one in the app's settings, put it in
`/etc/gitube-auth.env`, `sudo systemctl restart gitube-auth`, then delete the
old one on GitHub.

**Local development.** Run the helper with the dev origin allowed, and
`npm run dev` passes `/auth/` to it (vite.config.ts). The button shows when
`VITE_GITHUB_CLIENT_ID` is set, for example in a git-ignored `.env.local`:

```bash
GITHUB_CLIENT_ID=... GITHUB_CLIENT_SECRET=... ALLOWED_ORIGINS=http://localhost:5173 node server/auth/gitube-auth.mjs
```

## Search engines

The build writes what search engines read from `src/site.ts`: the canonical
links, share cards and structured data in `index.html` and
`about/index.html`, plus `robots.txt` and `sitemap.xml`. The deploy's smoke
test checks that the live about page, robots.txt and sitemap name the site.

`deploy/nginx/gitube.conf` answers paths other than `/`, `/about/`, `/privacy/` and real
files with a 404 status (still showing the app), so search engines don't take
every mistyped path for a copy of the home page. Install it as in "Updating
headers or the vhost"; until then those paths get the app with a 200, which
works but is untidy for search.

To get into Google: add the site in [Search Console](https://search.google.com/search-console)
as a **Domain** property for `latesailor.dev` (one DNS TXT record at
Namecheap covers every subdomain), then submit `sitemap.xml` under
Sitemaps and request indexing of `/`, `/about/` and `/privacy/` with URL Inspection. Bing
Webmaster Tools can import the property from Search Console.

## Moving to another domain

1. DNS: point the new domain at the VPS (step 1).
2. Change `SITE_URL` in `src/site.ts` and in `.github/workflows/deploy.yml`.
   The pages, sitemap, robots.txt, analytics domain and poster footer follow.
3. On the VPS, add the new name to the vhost's `server_name` and run
   `sudo certbot --nginx -d <new domain>`.
4. Make the old address a 301 to the new one, path and query string kept, as
   `deploy/nginx/repogarden-redirect.conf` does for repogarden. Keep it for
   good: share links and search results point at the old one.
5. In Search Console, add the new domain, then use **Change of address** on
   the old property so Google moves its ranking over.
6. In Umami, change the website's domain.

## Updating headers or the vhost

The pipeline only ships `dist/`. If you change a file in `deploy/nginx/`, put
it on the VPS by hand before merging the change that needs it.

For the headers snippet, step 6 has the commands (copy, `nginx -t`, reload,
check).

The vhost does not go the same way. In step 3 certbot added the HTTPS (443)
server block and the HTTP-to-HTTPS redirect to the live
`/etc/nginx/sites-available/gitube`, and `deploy/nginx/gitube.conf`
has neither, so installing it over the live file removes them. Copy it up as
in step 6, with `deploy/nginx/gitube.conf` in place of the snippet. On
the VPS, keep the live file (certbot's lines included) and install the new
one:

```bash
sudo cp /etc/nginx/sites-available/gitube ~/gitube.vhost.bak
sudo install -m 644 /tmp/gitube.conf /etc/nginx/sites-available/gitube
sudo nginx -t
```

Only if `nginx -t` says the test is successful, rerun certbot, without
reloading nginx first:

```bash
sudo certbot --nginx -d gitube.latesailor.dev
```

It finds the existing certificate: choose to reinstall it (not renew), and
redirect if it asks. Certbot puts the 443 block and the redirect back and
reloads nginx itself; a reload before that would serve the site without
HTTPS. If `nginx -t` fails, do not run certbot or reload: fix the file and
install it again. Then check `curl -sI https://gitube.latesailor.dev/`.

For a small change you can instead edit the live, certbot-managed file
(`sudo nano /etc/nginx/sites-available/gitube`, then `nginx -t` and a
reload), which keeps certbot's lines. Make the same change in
`deploy/nginx/gitube.conf`, without certbot's lines, so the two agree.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `VPS_SSH_KEY is not set` | Secret missing on this repo. Secrets are per repo, so the portfolio's copy does not count. |
| `Permission denied (publickey)` in the rsync step | The secret's key is not in `authorized_keys` on the VPS. |
| `Host key verification failed` | The VPS was rebuilt. Update `VPS_HOST_KEY` in the workflow from `ssh-keyscan -t ed25519 146.235.217.254`. |
| Smoke test fails on the first push | DNS or certbot (steps 1 and 3) not done yet. The files are already synced, so rerun the job afterwards. |
| Smoke test fails with "does not allow https://stats.latesailor.dev" | The headers snippet on the VPS predates analytics: step 6 was not done before merging. The files are already synced, so install the snippet as in step 6, then rerun the job. |
| Graph never loads, console shows a CSP error | Something new is fetched from another host. Add it to `connect-src` in the headers snippet. |
| Tracker blocked by CSP, or no pageviews in Umami | A console error naming `stats.latesailor.dev` under `script-src` or `connect-src`: the headers snippet on the VPS was not updated (step 6). No request for `script.js` in the Network tab: the website ID is empty (or not a UUID) in `.env.production`, so the build never adds the tracker. `script.js` loads but nothing is posted to `/api/send`: Do Not Track is on in that browser, `umami.disabled` is set in its localStorage, or the page's hostname is not exactly `gitube.latesailor.dev` (`npm run preview` on localhost counts only in a build made with `VITE_UMAMI_DOMAINS`, see README; `npm run dev` never loads the tracker). An ad blocker can block the script too. |
| "couldn't load that part of gitube", "couldn't load this part", "couldn't load the recorder" or "couldn't load the part of gitube that saves videos" | An optional part (replay, vs, metro, themes, export, people or cleanup tab; or person mode, a `?user=` link, with its recorder and poster) could not be fetched, even on its retry under a new URL (`src/lazy/chunk.ts`). Usually the connection dropped. A deploy is not the cause unless the tab was left open across deploys for more than 30 days (step 5 keeps earlier builds' files that long). Reloading fixes it, and the message offers the reload. |
| `assets/` keeps getting bigger | It should not: each deploy deletes the hashed files that no build has shipped for 30 days. Every deploy refreshes the modification time of each file in the current build, so a vendor chunk that never changes is never pruned. If the prune step fails, check that the deploy user can run `sudo find` without a password. |
