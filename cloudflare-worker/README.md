# মাহা এন্টারপ্রাইজ — Cloudflare Web/PWA Backend

এই Worker হলো Maha Enterprise-এর production Web/PWA backend। এটি React/Vite build-এর static assets পরিবেশন করে এবং ব্যবসার API request Cloudflare D1 database-এ পরিচালনা করে।

## ১. বর্তমান Architecture

```text
Desktop / iPhone / Browser
          |
          v
  Cloudflare Worker
     |          |
     v          v
  API routes   Static Assets (dist/)
     |
     v
 Cloudflare D1
```

- **Frontend:** React + TypeScript + Vite
- **Worker entry:** `cloudflare-worker/src/index.js`
- **Database binding:** `env.DB` → Cloudflare D1
- **Static assets binding:** `env.ASSETS` → root-এর `dist/`
- **Production domain:** `https://maha.nexobd.pro`

Electron Desktop mode আলাদা local SQLite database ব্যবহার করে। Web/PWA mode-এর data source Cloudflare D1।

## ২. Canonical Configuration

Repository root-এর `wrangler.toml` production deployment-এর canonical config। এতে Worker entry, static assets, D1 binding, custom domain route এবং production environment নির্ধারিত আছে।

`cloudflare-worker/wrangler.toml` একটি subfolder-relative legacy config এবং এতে root config-এর সব setting (যেমন custom route ও placement) নেই। Production deployment-এর জন্য root-এর `wrangler.toml` ব্যবহার করুন; subfolder config দিয়ে deploy করার আগে প্রয়োজনীয় setting মিলিয়ে নিন। সাধারণ GitHub Actions deployment repository root থেকে চলে.

## ৩. Build ও Deploy

Repository root থেকে:

```bash
npm ci
npm run build:vite
npx wrangler deploy
```

GitHub Actions workflow `.github/workflows/verify-deploy.yml` প্রথমে accounting, authorization, reliability ও build checks চালায়। সব verification সফল হলে `main` branch push-এ Cloudflare deployment চালায়।

GitHub Repository → Settings → Secrets and variables → Actions-এ নিচের secrets configure করতে হবে:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

API token শুধু GitHub Actions secret হিসেবে রাখুন; source code, issue, pull request বা chat-এ প্রকাশ করবেন না।

## ৪. Health Check

Browser-এ খুলুন:

```text
https://maha.nexobd.pro/api/health
```

- `status: ok` এবং `database: Cloudflare D1` হলে Worker ও D1 readiness সফল।
- Production-এ D1 binding বা initialization ব্যর্থ হলে endpoint non-success status দেবে। Production API তখন volatile in-memory data-তে লেনদেন গ্রহণ করবে না।

## ৫. Operational Safety

- Deploy-এর আগে GitHub Actions verification সফল হতে হবে।
- Production D1-এ schema বা data পরিবর্তনের আগে backup ও migration plan যাচাই করতে হবে।
- Worker source সরাসরি Dashboard-এ paste করে আলাদা Worker তৈরি করবেন না; এতে configuration drift হতে পারে।
- এই Worker architecture-এর জন্য Cloudflare Tunnel, Quick Tunnel বা `UPSTREAM_URL` প্রয়োজন নেই।
