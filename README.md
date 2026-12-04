# Penguin Search

Penguin Search is our campus lost-and-found app for Youngstown State University. Members can create and edit reports with photos, search by item or campus details, and submit private ownership claims or finder responses. Approval opens a two-person conversation. The participants choose a meeting place and both confirm the return. Returned items move to personal history. Administrators review flags, hide or restore reports and record reasons owners can see.

**Team** • Samir Karki, Prashant Gurung and Diego Morais Gonzalez  
**Course** • Software Engineering, Youngstown State University, Fall 2026

## Run the class build on Windows

Unzip the project into a local folder such as `C:\dev\penguin_search` and open that folder in VS Code. Run the commands below from the directory containing `pubspec.yaml`. The development setup uses Flutter 3.47.7, an Android SDK and running emulator, Node.js 24, npm, and PostgreSQL with its command-line tools available on PATH. PostgreSQL 17.12 was used for the final report checks. The local API listens on port 3000.

### 1. Install dependencies

```powershell
flutter pub get
npm.cmd --prefix .\backend ci
```

### 2. Prepare a new local database

These installation commands are for an empty setup. An existing project database that already contains migrations 001–015 is ready for step 3. Each `psql` command below connects as the local PostgreSQL administrator and prompts for its password. The second command also prompts for the new password for the restricted `penguin_app` role.

```powershell
psql -X -W -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 -f .\database\00_bootstrap_roles.sql
psql -X -W -h 127.0.0.1 -U postgres -d postgres -c "\password penguin_app"
psql -X -W -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 -f .\database\00_create_database.sql
psql -X -W -h 127.0.0.1 -U postgres -d penguin_search_setup_check -v ON_ERROR_STOP=1 -f .\database\install_migrations.psql
```

The installer runs all 15 migrations and four SQL checks. If `psql` is missing from PATH, run it using the full path to your PostgreSQL installation’s `bin\psql.exe`.

### 3. Start the backend

In PowerShell, connect as the app’s restricted database user. For live signup, the last two settings use the project Gmail address and its Google app password. Omit those two settings when using only local demo accounts. Enter the credentials at the prompts.

```powershell
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5432'
$env:PGDATABASE = 'penguin_search_setup_check'
$env:PGUSER = 'penguin_app'
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'penguin_app database password' -AsSecureString)).Password
$env:SMTP_USER = Read-Host 'Project Gmail address'
$env:SMTP_APP_PASSWORD = [System.Net.NetworkCredential]::new('', (Read-Host 'Gmail app password' -AsSecureString)).Password
npm.cmd --prefix .\backend start
```

The server prints `Backend running at http://127.0.0.1:3000`. Report photos are stored beneath your home folder in `PenguinSearchData\photos`. Set `PENGUIN_PHOTO_DIR` in the backend terminal before startup to use a different location.

### 4. Start the Flutter app

Open a second PowerShell terminal in the project root. Run `flutter devices` to see the current emulator ID. Replace `emulator-5554` below if yours differs.

```powershell
& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" -s emulator-5554 reverse tcp:3000 tcp:3000
flutter run -d emulator-5554 --dart-define=PENGUIN_API_ORIGIN=http://127.0.0.1:3000
```

For the browser development target, use `flutter run -d chrome --web-port=7357`. The included web development configuration forwards `/api` requests to the local backend. Android phone reminders use the Android notification permission. The source release targets local development, with Android and web runners. iOS, shared hosting, store signing and campus mail delivery require separate verification.

### 5. Try a two-account handoff

1. Create two test accounts. For the live signup path, each participant requests a code at their eligible YSU address and uses it to establish a Penguin Search password.
2. For a local demonstration without mail, run `node .\backend\scripts\createLocalTestAccount.js` twice from a terminal with the same database environment as step 3. Each run prints a new fictional member and a generated password. Use them only in this local database.
3. Sign in as the first member and post a found item with a photo. Sign in as the second member, find the listing and submit a private claim. As the report creator, approve the claim. Both participants can now chat and confirm the handoff. Each can check the result in their personal return history.
4. To demonstrate moderation, grant the administrator role to a verified test member by running the following command from the project root. It prompts for that member’s email, a separate administrator password, and the local PostgreSQL administrator password.

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File .\backend\scripts\manageAdministrator.ps1 -Action grant
```

The member’s ordinary password opens the student view. The administrator password opens **Needs review**. Have another member flag an active test report to populate the queue.

## Run the tests

```powershell
npm.cmd --prefix .\backend test
flutter test --dart-define=PENGUIN_API_ORIGIN=http://127.0.0.1:3000
```

For the 18 component cases and six service-level end-to-end scenarios reported in Assignment 5, run the following command. Install the backend dependencies first. The runner uses PostgreSQL’s `initdb` and `pg_ctl` programs. If they are outside PATH, set `PENGUIN_QA_PG_BIN` to the directory containing both. Run the assessment as an ordinary OS user.

```powershell
node .\assessment\run.cjs all
```

The assessment creates two temporary PostgreSQL clusters, random local ports, generated images and a local capture mailbox. It removes the clusters afterward and writes actual results into `assessment/results`. To run one suite, replace `all` with `components` or `system`. The `assessment/evidence` directory contains the original report-run summaries. In these automated tests the verification message is captured locally, so receiving a code in a real YSU inbox is a separate field check.

To replay the three Flutter screen journeys against the disposable backend, set `FLUTTER_ROOT` to your Flutter SDK, keep port 8183 free, and run `node assessment/run.cjs ui`. This optional test uses the native `curl` command and saves screenshots under `build/verification-screenshots`. Then run `node assessment/run.cjs ui-return` to replay signup, report validation, a found-item claim and return history through the mobile UI. This second test uses a local capture mailbox and a generated gallery image. The ordinary Flutter suite runs independently.

To repeat the local load check, run `node assessment/run.cjs benchmark`. It seeds 10,000 synthetic reports, runs 60 timed searches from 10 signed-in users and checks each returned row count. Timings depend on the machine.

## Source layout

| Folder | Contents |
| --- | --- |
| `lib/`, `assets/` | Flutter screens, member and administrator views, and the team logo |
| `android/`, `web/` | Platform launchers, Android notification integration, and browser setup |
| `backend/` | Express API, authentication, photo handling, data repositories and tests |
| `database/` | PostgreSQL roles, ordered migrations and validation scripts |
| `test/` | Flutter unit and widget tests |
| `assessment/` | Assignment 5 component and system tests, runner and evidence |
