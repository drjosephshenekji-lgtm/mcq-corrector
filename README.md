# MCQ Corrector (Android)

Developed by **Dr. Joseph George Shenekji**. Free to download and use.

Marks multiple-choice answer sheets with the phone's live camera.

- Hold each page up to the camera; it is captured automatically when steady.
- Claude reads the circled answers, the handwritten name and number, and the exam model (A or B).
- Two-page exams are joined per student. Double answers, unclear or changed marks are flagged for review.
- Results export as a CSV file (Downloads folder, with a share option).

## Install
Open the **Releases** page of this repository, download `MCQ-Corrector.apk` on your phone, and open it. Android will ask you to allow installing from this source.

## First run
Open **Setup** and paste an Anthropic API key (from console.anthropic.com). The key stays on the phone. The answer keys for models A and B are built in; you can load a solved model (.docx with the correct box shaded black) or type a key.

## Build
GitHub Actions builds the APK on every push to `main` (`.github/workflows/build.yml`).
The page itself is `app/src/main/assets/index.html`.
