# Tindahan 1.3 (pending orders, photos of people, graph, load margins, liters, bulk price, new photo crop screen)

Items with photos and barcodes, selling with change, utang (partial payments, oldest first),
e-load and GCash records with reference number or receipt photo, reports by day/month/year
(view or export), expenses, low stock and expiry alerts, quick items, PIN lock,
backup and restore, dark/light mode, text and button size.

## UPDATING from the first version (do this first)
1. In your GitHub repository, upload everything from this zip over the old files
   (Add file > Upload files, drag the folder contents, commit). Do NOT delete anything
   and do NOT change the secrets. The same signing key is used.
2. Open the Actions tab and wait for the green check (about 10 to 15 minutes).
3. Open the Releases section (right side of the repository page), open the newest "tind4han-mock" release, download the .apk and install it OVER the old app. Do not uninstall first:
   your items, photos and sales stay.
4. Open Settings > Back up now and keep the file somewhere safe (Google Drive, or send it to yourself).
   Do this every week. The app reminds you after 7 days.

Needs a phone with Android 7 or newer.

## 1. Create the repository
1. Sign up at github.com.
2. Tap **+** > **New repository**. Name it `tindahan`, choose **Private**, check **Add a README file**, create.

## 2. Upload the code (use a computer)
1. Unzip `tindahan.zip`.
2. In the repository: **Add file** > **Upload files**.
3. Open the unzipped `tindahan` folder, select **everything inside it**, and drag it onto the page.
   Drag the contents, not the outer folder. Then **Commit changes**.
4. The `.github` folder is hidden on some computers and is often skipped. Create it by hand:
   **Add file** > **Create new file**, type the name `.github/workflows/build.yml`,
   paste the contents of the separate `build.yml` file, and commit.
   (If it is already there, skip this.)

## 3. Add the signing key (once)
**Settings** > **Secrets and variables** > **Actions** > **New repository secret**. Add two:

| Name | Value |
|---|---|
| `KEYSTORE_BASE64` | the whole text of `KEYSTORE_BASE64.txt` |
| `KEYSTORE_PASSWORD` | the text of `KEYSTORE_PASSWORD.txt` |

Keep `tindahan-release.p12` and the password somewhere safe. **Never upload them as files to the repository.**
Without the same key, a new version cannot be installed over the old one.

## 4. Build
**Actions** tab > **Build APK** > **Run workflow**. The first build may take 15 to 30 minutes.
A run that started before you added the secrets will show as failed; that is expected.

## 5. Install on the phone
1. Open the finished (green) run, scroll to **Artifacts**, download `tindahan-apk` (a zip).
2. Unzip it, copy the `.apk` to the phone, and tap it.
3. Allow **Install unknown apps** when asked.

## Updating later
Upload the changed files the same way, wait for the build, and install the new APK
**over** the old one. Do not uninstall first.

## If a build fails
Open the red run, click the failed step, copy the last 50 or so lines, and send them to Claude.

## Phone test checklist
- [ ] Add an item with a photo from the camera and one from the gallery
- [ ] Scan a barcode (new and saved)
- [ ] Sell by piece, by pack, by kilo, and by peso amount
- [ ] Check the change, then cancel a sale and check the stock returns
- [ ] Largest text and button size, in dark and light mode
- [ ] Close the app, reopen it, and check the items are still there
