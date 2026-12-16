# মাহা এন্টারপ্রাইজ (Maha Enterprise)
### Desktop + Web/PWA শস্য আড়ত ও পাইকারি ব্যবসা ব্যবস্থাপনা সফটওয়্যার
**Business Inventory, Accounts & Invoicing Management System**

---

## ১. প্রতিষ্ঠানের পরিচিতি ও হেডার তথ্য (Business Profile)
- **প্রতিষ্ঠানের নাম:** মাহা এন্টারপ্রাইজ (Maha Enterprise)
- **প্রোপ্রাইটর:** মোঃ আব্দুর রশিদ সরকার এন্ড সন্স
- **মোবাইল নম্বর:** আলজাবির: `01711054499` | আব্দুর রশিদ: `01711703241`
- **ঠিকানা ও মোকাম:** চাঁচকৈড় বাজার, গুরুদাসপুর, নাটোর (Chanchkoir Bazar, Gurudaspur, Natore)
- **প্রধান বাণিজ্য শস্য:** সরিষা (মাঘি/টোরি), ভুট্টা, তোষা পাট, গম, আমন ধান, বোরো ধান, খেশারী কলাই, মসুর ডাল ইত্যাদি।
- **বাণিজ্যিক মডেল:** সরাসরি নিজস্ব স্টক বাণিজ্য (ক্রয় -> গুদামজাতকরণ/রোদে শুকানো -> পাইকারি বিক্রয়/চালান)। কোনো কমিশন দালালি মোড নেই।

---

## ২. প্রযুক্তি ও আর্কিটেকচার (Technical Stack)
- **পরিবেশ:** Windows 10/11 Electron Desktop এবং Cloudflare-এ হোস্ট করা Web/PWA—দুই মোডেই ব্যবহারযোগ্য।
- **Frontend:** React 18 + TypeScript + Vite + Tailwind CSS; Desktop, Desktop Browser এবং iPhone Safari-তে responsive UI।
- **Desktop Database:** লোকাল SQLite (`better-sqlite3`), Electron IPC-এর মাধ্যমে অ্যাক্সেস; WAL ও ACID transaction ব্যবহৃত।
- **Web Backend:** Cloudflare Worker API + Cloudflare D1 (SQLite Edge Database)। Production web mode-এ ব্যবসার ডেটা D1-এ সংরক্ষিত হয়; Worker-এর in-memory fallback production accounting-এর জন্য ব্যবহার করা হয় না।
- **Static Assets & Domain:** Vite build-এর `dist` ফোল্ডার Cloudflare Worker Assets দিয়ে পরিবেশন হয়; custom domain `maha.nexobd.pro`।
- **টাইপোগ্রাফি ও ভাষা:** সম্পূর্ণ বাংলা ও ইংরেজি সমর্থনসহ ঐতিহ্যবাহী আড়তদার ও মিলারদের উপযোগী ইনভয়েসিং এবং দ্রুত কিবোর্ড ডেটা এন্ট্রি ব্যবস্থা।

---

## ৩. প্রধান মডিউল ও আর্থিক হিসাব-নিকাশ (Core Modules & Logic)

### ৩.১ শস্যের ওজন ও একক রূপান্তর (Grain Weight & Units Management)
- **বাংলাদেশি পাইকারি মোকাম মান:** ১ মন = ৪০ কেজি।
- **ইনপুট মোড:**
  1. `মন + কেজি`: যেমন ৫০ মন ২০ কেজি = ২০২০ কেজি।
  2. `মোট সরাসরি কেজি`: যেমন ২০২০ কেজি = ৫০ মন ২০ কেজি।
- **খালি বস্তার ওজর বাদ (Empty Bag Tare Weight):** বস্তা প্রতি ০.৮৫ কেজি বা কাস্টম ওজর বাদ দিয়ে স্বয়ংক্রিয়ভাবে **খাঁটি ওজন (Net Weight)** এবং **হিসাবি মোট মন** নির্ধারণ।

### ৩.২ ক্রয় ও স্টক-ইন (Purchase & Landed Cost)
- বেপারী বা চাষী নির্বাচন এবং দ্রুত নতুন পার্টি এন্ট্রি।
- শস্যের মোট ক্রয়মূল্য: `খাঁটি মন × মন প্রতি দর`।
- **ল্যান্ডেড কস্ট (Landed Cost):** কুলি/লেবার খরচ, গাড়ি ভাড়া, খালি বস্তার খরচ ও অন্যান্য আনুষঙ্গিক খরচ যুক্ত হয়ে পণ্যের কার্যকর মন প্রতি ক্রয়মূল্য নির্ধারণ করে।
- **ওয়েইটেড এভারেজ কস্ট (WAC):** নতুন শস্য ক্রয়ের সাথে সাথে গুদামে থাকা পূর্বের স্টক ও মূল্যের সমন্বয়ে স্বয়ংক্রিয়ভাবে নতুন WAC আপডেট হয়:
  $$\text{New WAC per KG} = \frac{(\text{Current Stock KG} \times \text{Current WAC}) + \text{Total Landed Cost}}{\text{Current Stock KG} + \text{Net Purchase KG}}$$
- পরিশোধ: ক্যাশ ড্রয়ার থেকে নগদ, ব্যাংক চেক, সম্পূর্ণ বাকি বা আংশিক বকেয়া।

### ৩.৩ বিক্রয় ও ডেলিভারি চালান (Sales & Challan Invoicing)
- মিলার বা পাইকার নির্বাচন, পরিবহন তথ্য (ট্রাক নম্বর, চালকের নাম ও মোবাইল, গন্তব্য)।
- স্টকের পর্যাপ্ততা যাচাই ও সতর্কতা।
- ইনভয়েস সমন্বয়: লোডিং চার্জ যোগ (+), ছেঁড়া/ভেজা বস্তা কর্তন বাদ (-), নগদ ছাড় বা কমিশন বাদ (-)।
- **প্রিন্টেবল রসিদ:**
  - **A4 (ফুল পেইজ)** এবং **A5 (হাফ পেইজ)** প্রিন্ট প্রিভিউ।
  - **বিল ও চালান (Full Financial Invoice)** অথবা শুধু **ডেলিভারি চালান (Delivery Gatepass)** মোড।
  - টাকায় কথায় রূপান্তর (In Words in Bengali): যেমন *"পঁচাত্তর হাজার চারশত টাকা মাত্র"*।

### ৩.৪ শুকতি ও আর্দ্রতা ঘাটতি ট্র্যাকিং (Stock Adjustment & Wastage)
- রোদে শুকানো বা গুদামে সংরক্ষণের ফলে প্রাকৃতিক ওজন ঘাটতি ট্র্যাকিং।
- ঐতিহাসিক ক্রয় বিল বা লেনদেনে হাত না দিয়ে সরাসরি বর্তমান ফিজিক্যাল স্টক সমন্বয়।
- বর্তমান WAC অনুযায়ী ঘাটতির আর্থিক ক্ষতি হিসাবভুক্ত করা হয় যা লাভ-ক্ষতি বিবরণীতে প্রদর্শিত হয়।

### ৩.৫ পার্টি খাতা ও দৈনিক ক্যাশ বই (Party Ledgers & Daily Cashbook)
- **পার্টি খাতা (Party Ledger):** দেনাদার (ক্রেতা/মিলার) ও পাওনাদার (বেপারী/চাষী) উভয়ের জন্য রিয়েল-টাইম রানিং ব্যালেন্স খাতা। বকেয়া আদায় বা পরিশোধ ভাউচার এন্ট্রি ও স্টেটমেন্ট প্রিন্ট।
- **দৈনিক ক্যাশ বই (Daily Cashbook):** প্রারম্ভিক ক্যাশ জের (Opening), আজকের নগদ জমা (Inflow), আজকের নগদ খরচ (Outflow) এবং সমাপনী ব্যালেন্স (Closing)।
- **ড্রয়ার ক্যাশ চেক:** ড্রয়ারে থাকা বাস্তব টাকা গুনে ইনপুট দিয়ে সিস্টেম উদ্বৃত্ত বা ঘাটতি তাৎক্ষণিক যাচাই।
- **লাভ-ক্ষতি বিবরণী (P&L Report):** নির্দিষ্ট সময়কালের বিক্রয় আয়, COGS, শুকতি ক্ষতি ও পরিচালন খরচের সমন্বয়ে খাঁটি নিট লাভ প্রদর্শন।

### ৩.৬ অফলাইন ব্যাকআপ ও ডাটা নিরাপত্তা (Offline Data Safety & Backup)
- **এক ক্লিকে ব্যাকআপ:** কম্পিউটারের হার্ডডিস্ক বা যুক্ত পেনড্রাইভে টাইমস্ট্যাম্পসহ সম্পূর্ণ ডাটাবেস স্ন্যাপশট এক্সপোর্ট।
- **অটো-ব্যাকআপ:** সফটওয়্যার বন্ধ (Exit) করার সময় স্বয়ংক্রিয়ভাবে ব্যাকআপ ফোল্ডারে ফাইল সংরক্ষণ।
- **ইন্টিগ্রিটি চেক:** SQLite ডাটাবেস সম্পূর্ণ ত্রুটিমুক্ত কিনা তা এক ক্লিকে যাচাই করার সুবিধা।

---

## ৪. সফটওয়্যার চালানোর নিয়মাবলী (How to Run)

### প্রস্তুতকরণ ও বিল্ড:
```bash
# ডিপেন্ডেন্সি ইনস্টল (যদি ইতিমধ্যে না থাকে)
npm install

# প্রোডাকশন বিল্ড
npm run build
```

### সফটওয়্যার চালু করুন:
- ফোল্ডারে থাকা `run.bat` ফাইলে ডাবল-ক্লিক করুন।
- অথবা কমান্ড লাইনে লিখুন:
  ```bash
  npm start
  ```

---

## ৫. Web/PWA Build & Cloudflare Deployment

Production Web/PWA deployment-এর canonical configuration হলো repository root-এর `wrangler.toml`।

- **Worker entry:** `cloudflare-worker/src/index.js`
- **Static web build:** `dist/`
- **Database binding:** `DB` → Cloudflare D1
- **Production environment:** `ENVIRONMENT = "production"`

Manual deployment (repository root থেকে):

```bash
npm ci
npm run build:vite
npx wrangler deploy
```

GitHub Actions-এর `main` branch push সফল verification-এর পর Cloudflare deploy করে। এজন্য Repository Settings → Secrets and variables → Actions-এ `CLOUDFLARE_API_TOKEN` এবং `CLOUDFLARE_ACCOUNT_ID` secrets configure থাকতে হবে। Secret value কখনো source code-এ রাখা যাবে না।

**গুরুত্বপূর্ণ:** বর্তমান Web/PWA backend সরাসরি Cloudflare Worker + D1 ব্যবহার করে। পুরোনো Cloudflare Tunnel / `UPSTREAM_URL` নির্দেশনা এই deployment architecture-এর জন্য প্রযোজ্য নয়।

---

## ৬. কিবোর্ড শর্টকাট (Keyboard Shortcuts)
- **F1:** ড্যাশবোর্ড (Dashboard)
- **F2:** নতুন শস্য ক্রয় (Purchase Entry)
- **F3:** নতুন বিক্রয় ও চালান (Sale & Challan)
- **F4:** দৈনিক ক্যাশ বই (Daily Cashbook)

