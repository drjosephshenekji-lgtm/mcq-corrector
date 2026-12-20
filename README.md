# MCQ Corrector (Android)

Developed by **Dr. Joseph George Shenekji**. Free to download and use.

Marks multiple-choice answer sheets with the phone's live camera.

- Hold each page up to the camera; it is captured automatically when steady.
- Works fully offline and free: the sheet is read on the phone (OpenCV), with no internet, account or key.
- Reads the circled answers, the printed model letter (A or B) and the handwritten student number; the name is shown as written so you can type it.
- Two-page exams are joined per student. Double answers, unclear or changed marks are flagged for review.
- Results export as a CSV file (Downloads folder, with a share option).

## Install
Open the **Releases** page of this repository, download `MCQ-Corrector.apk` on your phone, and open it. Android will ask you to allow installing from this source.

## First run
No setup needed. The answer keys for models A and B are built in; you can load a solved model (.docx with the correct box shaded black) or type a key.

## Build
GitHub Actions builds the APK on every push to `main` (`.github/workflows/build.yml`).
The page itself is `app/src/main/assets/index.html`.
