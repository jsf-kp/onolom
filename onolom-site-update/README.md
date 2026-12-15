# ONO LOM

The ONO LOM site: a public front page, and the case work behind one password.
Built first as a Claude artifact, then served here by a small Node server on Clever Cloud.

## How it works

Everyone sees the front page. `content.json` is served without the cases until someone signs in,
and the case images under `/img/cases/` return 404 until then.

Visitors sign in at `/login.html` with their name and `SITE_PASSWORD`, and land on the full portfolio.
Johanna signs in with `OWNER_PASSWORD` and also sees the owner view: who opened which case, and when.
Changing either password signs out everyone who used it.

The page talks to the server through `public/claude-shim.js`, which gives it the same `db` and `user`
API it uses as a Claude artifact. The only data kept is `views/<person>`: each visitor writes their own
log, and only the owner reads them all.

## Updating the site from the artifact

Export the artifact's `index.html`, `content.json` and `img/` into a folder named `artifact/`
(it is git-ignored), then:

    npm run build

This writes `public/index.html` with three.js loaded from this site and the shim added, copies
`content.json`, and copies only the images `content.json` uses. Commit and push to deploy.

## Run locally

    npm install
    OWNER_PASSWORD=... SITE_PASSWORD=... npm start

Without a database URL it uses an in-memory SQLite database. Open http://localhost:8080.

## Deploy on Clever Cloud

1. In the Clever Cloud console: Create, an application, Node.js, linked to this GitHub repository.
   Choose the Paris region and the smallest (XS or nano) instance.
2. Add a PostgreSQL add-on (the free DEV plan is enough) and link it to the application.
   Clever Cloud then sets `POSTGRESQL_ADDON_URI` for you.
3. Set these environment variables on the application:

   | Variable | Value |
   | --- | --- |
   | `OWNER_PASSWORD` | your own password |
   | `SITE_PASSWORD` | the password you give to people who may see the cases |
   | `SESSION_SECRET` | a long random string, e.g. from `openssl rand -hex 32` |
   | `APP_URL` | first the `https://...cleverapps.io` address, later `https://onolom.com` |
   | `CC_NODE_VERSION` | `22` |

4. Deploy. Check `https://<your-app>.cleverapps.io/health` returns `{"ok":true}`.

Never put the passwords or the secret in the repository.

## Point onolom.com at Clever Cloud (one.com)

1. In Clever Cloud, application, Domain names: add `onolom.com` and `www.onolom.com`,
   and make `onolom.com` the primary domain. The panel shows the exact DNS records to use.
2. In one.com: Advanced settings, DNS settings for onolom.com. Remove the existing A and CNAME
   records that point to Framer for `@` and `www`. Leave MX and other mail records alone.
3. Add:
   - `www` CNAME `domain.par.clever-cloud.com.`
   - `@` A records, one for each IP the Clever Cloud Domain names panel lists for Paris
     (at the time of writing 91.208.207.214 to .218 and 91.208.207.220 to .223).
4. Wait for DNS (minutes to a few hours). Clever Cloud issues the HTTPS certificate on its own.
5. Set `APP_URL` to `https://onolom.com` and restart. The server then sends `www.onolom.com`
   and the cleverapps address to `https://onolom.com`.
6. When the new site is live, cancel the Framer site and its custom domain.
