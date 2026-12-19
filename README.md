# SepsiOmics — AI Multi-Omics Sepsis Prediction & Bedside Triage

SepsiOmics is a clinical decision support web and Android application with user authentication (Login / Sign Up), a Node.js + Supabase backend, and an explainable multi-omics sepsis prediction pipeline.

> **Disclaimer:** SepsiOmics is a clinical decision support foundation built for bioinformatics research, education, and prototype evaluation. It is **not** a certified medical device and is **not** intended for live clinical diagnosis or treatment decisions.

---

## Why SepsiOmics?

1. **Detect Sepsis Earlier Than Classical Rules:** Traditional bedside rules (such as SIRS or qSOFA) often trigger only after physiological decompensation is already underway. Combining routine vitals with proteomics, genomics, and metabolomics markers surfaces early immune and metabolic drift.
2. **Explainable AI Instead of a Black Box:** Clinicians and researchers need to see *why* a risk score is high. Every prediction breaks down per-biomarker contributions, abnormal flags (`abnormal-low` / `abnormal-high`), and top drivers.
3. **Actionable Traffic-Light Triage:** Raw probabilities are translated into clear bedside tiers (**Green** stable, **Yellow** warning, **Red** critical risk) along with printable bedside cards and downloadable reports.
4. **Authenticated & Database-Backed:** Users sign up and sign in via Supabase Auth through the Node.js API server, and patient prediction cohorts are stored per user in Supabase PostgreSQL (with local cache fallback if the server is offline).

---

## How It Works

### 1. Application Workflow
* **Home (`/`):** Public overview of the multi-omics pipeline ([`src/routes/index.jsx`](src/routes/index.jsx)).
* **Login (`/login`) & Sign Up (`/signup`):** Email/password authentication backed by the Node.js server and Supabase Auth ([`src/routes/login.jsx`](src/routes/login.jsx), [`src/routes/signup.jsx`](src/routes/signup.jsx)). Protected clinical pages (`/upload`, `/results`, `/monitor`) redirect unauthenticated visitors to `/login` via [`ProtectedRoute`](src/components/ProtectedRoute.jsx).
* **Upload Patient Data (`/upload`):** Protected page to drag-and-drop a CSV file, download a template CSV, or load built-in PhysioNet 2019 (10 patients) and MIMIC-IV (5 patients) cohorts ([`src/routes/upload.jsx`](src/routes/upload.jsx)).
* **Prediction Results (`/results`):** Protected dashboard with patient roster, Green/Yellow/Red triage cards, 1-click evaluator scenario toggles, Recharts feature-importance bar chart, probability radial gauge, top biomarker drivers, text report export, and printable bedside clinical card ([`src/routes/results.jsx`](src/routes/results.jsx)).
* **Live ICU Monitor (`/monitor`):** Protected simulated bedside telemetry replay across 3 ICU profiles (`BED-01`, `BED-04`, `BED-07`) computing live Shock Index (`HR / SBP`), Mean Arterial Pressure (`MAP`), estimated decompensation window, and simulated treatment/fluid response ([`src/routes/monitor.jsx`](src/routes/monitor.jsx)).
* **Biomarker Reference (`/biomarkers`):** Public reference catalog of all 14 biomarkers grouped by omics layer ([`src/routes/biomarkers.jsx`](src/routes/biomarkers.jsx)).

### 2. Multi-Omics Scoring Pipeline (`src/lib/sepsis-model.js`)
Both the Node.js backend (`server/index.js`) and client fallback (`src/lib/results-store.js`) share the same `scoreRecord(record)` engine covering **14 biomarkers across 4 layers**:

| Layer | Biomarker Keys |
| :--- | :--- |
| **Clinical** | `lactate`, `wbc`, `heart_rate`, `resp_rate`, `temperature`, `sbp` |
| **Proteomics** | `crp`, `procalcitonin`, `il6`, `tnf_alpha` |
| **Genomics** | `hla_dr` *(inverse weight — low HLA-DR signals immunoparalysis)*, `tlr4_expr` |
| **Metabolomics** | `lactic_acid_met`, `kynurenine` |

### 3. Node.js Server + Supabase Database (`server/` & `supabase/schema.sql`)
* `GET /health` — reports API status and checks Supabase database connectivity.
* `POST /api/v1/auth/signup` — creates a user in Supabase Auth and syncs `public.users`.
* `POST /api/v1/auth/login` — signs in via Supabase Auth and returns access/refresh tokens.
* `GET /api/v1/auth/me` — verifies the Bearer token and returns the active user profile.
* `GET /api/v1/predictions` — loads the authenticated user's saved predictions from Supabase `public.predictions`.
* `POST /api/v1/predictions/batch` — scores 1–500 patient records and persists them to `public.predictions`.
* `DELETE /api/v1/predictions` — clears the authenticated user's saved predictions from Supabase.

---

## CSV Upload Format

The uploader parses plain-text **CSV** files (and delimited `.txt`/`.tsv` files) using `PapaParse` with `header: true` ([`src/routes/upload.jsx`](src/routes/upload.jsx)). Binary Excel files (`.xlsx`, `.xls`) are **not** supported.

* **Row 1:** Header row with column names.
* **Rows 2+:** One patient per row.
* **Identifier (optional):** `patient_id` or `id` (defaults to `Patient 1`, `Patient 2`, … if omitted).
* **Biomarker columns (optional):** Any subset of the 14 numeric keys listed above; missing columns are skipped.

Sample files in the repository root:
* [`physionet_sepsis_benchmark.csv`](physionet_sepsis_benchmark.csv) (10 benchmark patients)
* [`mimic_iv_icu_cohort.csv`](mimic_iv_icu_cohort.csv) (5 ICU patients)

---

## Setup & Running Locally

### 1. Configure Your Own Supabase Project
1. Create a project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in your Supabase dashboard and run [`supabase/schema.sql`](supabase/schema.sql).
   *(Tip: For quick college testing without waiting on email verification, you can disable **Confirm email** under Supabase **Authentication → Providers → Email**.)*
3. Copy `.env.example` to `.env` and fill in your Supabase project credentials:
   ```bash
   cp .env.example .env
   ```
   ```env
   VITE_API_BASE_URL=
   PORT=5000
   CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,capacitor://localhost,https://localhost,http://localhost
   SUPABASE_URL=https://your-project-id.supabase.co
   SUPABASE_PUBLISHABLE_KEY=your-supabase-publishable-key
   SUPABASE_SECRET_KEY=your-supabase-secret-key
   ```
   *(Legacy `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` names are also supported.)*

### 2. Install & Start Backend + Frontend
Requires **Node.js** (v20+ / v22+ recommended) and **npm**:

```bash
npm install
```

Run the **Node.js API server** (Terminal 1):
```bash
npm run server
```

Run the **Vite frontend** (Terminal 2, opens at `http://127.0.0.1:5173`):
```bash
npm run dev
```

Other scripts:
* `npm run build` — production Vite build into `dist/`
* `npm run preview` — preview `dist/` locally
* `npm run lint` — run ESLint
* `npm run format` — format with Prettier

---

## Building the Android APK

The app is packaged for Android with **Capacitor** (`appId`: `com.saveetha.sepsiomics`).

> **Note:** Inside the Android app, open **Server Connection Settings** on the Login page to enter your deployed Node.js server URL or PC LAN IP (e.g., `http://192.168.1.10:5000/api/v1` or `http://10.0.2.2:5000/api/v1` on an Android emulator), or check **Use Offline Device Account** for standalone phone testing without a server.

### Option 1: GitHub Actions
Pushing to `main` or `master` (or triggering **Build Android APK** via `workflow_dispatch`) runs [`.github/workflows/build-apk.yml`](.github/workflows/build-apk.yml) and uploads `SepsiOmics-Debug-APK` (`app-debug.apk`).

### Option 2: Local Build
Requires **JDK 21** and **Android SDK (API 36)** with `JAVA_HOME` and `ANDROID_HOME` configured:

```bash
npm run build
npx cap sync android
cd android
./gradlew testDebugUnitTest assembleDebug   # Windows: .\gradlew.bat testDebugUnitTest assembleDebug
```

---

## Project Structure

```text
.
├── .github/workflows/build-apk.yml   # CI workflow to build Android Debug APK
├── android/                          # Capacitor Android native project
├── public/                           # Static PWA icons and manifest.json
├── server/
│   ├── env.js                        # .env loader and Supabase config validation
│   ├── index.js                      # Express API (auth, predictions, health)
│   └── supabase.js                   # Supabase public & service-role clients
├── src/
│   ├── assets/hero-omics.jpg         # Hero artwork
│   ├── components/
│   │   ├── Header.jsx                # Nav bar with Login / Sign Up / Sign Out
│   │   └── ProtectedRoute.jsx        # Redirects unauthenticated users to /login
│   ├── lib/
│   │   ├── api.js                    # API client & local session helper
│   │   ├── benchmark-data.js         # Built-in PhysioNet 2019 & MIMIC-IV cohorts
│   │   ├── download.js               # Web + Capacitor native file export/share
│   │   ├── results-store.js          # Backend-first prediction store + cache fallback
│   │   └── sepsis-model.js           # 14-biomarker multi-omics scoring engine
│   ├── routes/
│   │   ├── __root.jsx
│   │   ├── index.jsx                 # Home / landing page
│   │   ├── login.jsx                 # Clinical login page
│   │   ├── signup.jsx                # Account registration page
│   │   ├── upload.jsx                # Protected CSV & cohort loader
│   │   ├── results.jsx               # Protected triage dashboard & XAI charts
│   │   ├── monitor.jsx               # Protected simulated ICU bedside monitor
│   │   └── biomarkers.jsx            # Multi-omics biomarker reference
│   ├── main.jsx
│   ├── router.jsx
│   ├── routeTree.gen.js
│   └── styles.css
├── supabase/
│   └── schema.sql                    # PostgreSQL schema, trigger & RLS policies
├── .env.example                      # Environment variable template
├── capacitor.config.json
├── mimic_iv_icu_cohort.csv
├── physionet_sepsis_benchmark.csv
├── package.json
└── vite.config.js
```
